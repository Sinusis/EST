// ==UserScript==
// @name         Eddy Support Toolkit
// @namespace    https://helpdeskeddy.com/userscripts/est
// @version      1.9.5.19
// @author       https://t.me/LasqaMortale
// @description  Toolkit and optional modules for HelpDeskEddy.
// @homepageURL  https://github.com/Sinusis/EST
// @supportURL   https://github.com/Sinusis/EST/issues
// @downloadURL  https://raw.githubusercontent.com/Sinusis/EST/main/EST.user.js
// @updateURL    https://raw.githubusercontent.com/Sinusis/EST/main/EST.user.js
// @match        https://docsinbox.helpdeskeddy.com/ru/*
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(() => {
    'use strict';

    const STORAGE_KEY = 'emoji_hotbar_native_v96';
    const HOTBAR_ENABLED_KEY = 'est_module_emoji_hotbar_enabled';
    const DEFAULT_EMOJIS = ['😊', '😂', '👍', '🔥', '🎉', '❤️'];
    const HAS_EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u;
    const EMOJI_PATTERN = /(?:\p{Extended_Pictographic}(?:\uFE0F|\uFE0E|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic}(?:\uFE0F|\uFE0E|\p{Emoji_Modifier})?)*|\p{Regional_Indicator}{2}|\d\uFE0F?\u20E3)/gu;
    const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : null;

    const extractEmojis = text => segmenter
        ? [...segmenter.segment(text)].map(({ segment }) => segment).filter(part => HAS_EMOJI.test(part))
        : text.match(EMOJI_PATTERN) || [];

    function changedText(previous, current) {
        let start = 0;
        while (start < previous.length && start < current.length && previous[start] === current[start]) start++;

        let oldEnd = previous.length;
        let newEnd = current.length;
        while (oldEnd > start && newEnd > start && previous[oldEnd - 1] === current[newEnd - 1]) {
            oldEnd--;
            newEnd--;
        }
        return current.slice(start, newEnd);
    }

    function mutationsTouch(records, selector) {
        return records.some(record => {
            const target = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
            if (target?.closest(selector)) return true;
            return [...record.addedNodes, ...record.removedNodes].some(node =>
                node.nodeType === Node.ELEMENT_NODE && (node.matches(selector) || node.querySelector(selector))
            );
        });
    }

    class EmojiHotbar {
        constructor() {
            const saved = GM_getValue(STORAGE_KEY, DEFAULT_EMOJIS);
            this.emojis = [...new Set((Array.isArray(saved) ? saved : DEFAULT_EMOJIS)
                .filter(emoji => typeof emoji === 'string' && emoji.length))];

            this.enabled = GM_getValue(HOTBAR_ENABLED_KEY, true) !== false;
            this.editor = null;
            this.panel = null;
            this.nativeWrapper = null;
            this.wrapper = null;
            this.editorObserver = null;
            this.domObserver = null;
            this.activeRemoveBtn = null;
            this.removeTimeout = null;
            this.draggedButton = null;
            this.dragMoved = false;
            this.lastEditorText = '';

            this.start();
        }

        start() {
            this.injectStyles();
            this.observeDOM();
            if (!this.enabled) return;
            this.tryMount();
            if (this.removeClickListener) return;
            this.removeClickListener = event => {
                if (this.activeRemoveBtn && !(event.target instanceof Element && event.target.closest('.emoji-btn'))) {
                    this.resetRemoveState();
                }
            };
            document.addEventListener('click', this.removeClickListener);
        }

        setEnabled(enabled) {
            this.enabled = enabled;
            GM_setValue(HOTBAR_ENABLED_KEY, enabled);
            if (enabled) return this.start();

            this.editorObserver?.disconnect();
            this.removeNativeEmojiPlugin();
            this.resetRemoveState();
            if (this.panel?.isConnected && this.nativeWrapper && this.wrapper) {
                this.wrapper.insertBefore(this.nativeWrapper, this.panel);
            }
            this.panel?.remove();
            this.panel = null;
            this.editor = null;
            this.wrapper = null;
            if (this.removeClickListener) document.removeEventListener('click', this.removeClickListener);
            this.removeClickListener = null;
        }

        injectStyles() {
            if (this.stylesInjected) return;
            this.stylesInjected = true;
            GM_addStyle(`
                .emoji-hotbar {
                    margin-bottom: 8px; padding: 6px; background: #fff;
                    border: 1px solid #e5e7eb; border-radius: 8px;
                    box-shadow: 0 2px 6px rgba(0,0,0,.05);
                    display: flex; flex-wrap: wrap; align-items: center; gap: 6px;
                }
                .ticket-editor__ckeditor .ck-editor__main { position: relative; }
                .ticket-editor__ckeditor .ck-editor__main::before {
                    content: ''; position: absolute; z-index: 1; top: 0; left: 0; right: 0;
                    height: 1px; background: #dcdfe6; pointer-events: none;
                }
                .emoji-hotbar .ticket-editor__emoji-box .el-button {
                    width: 32px !important; height: 32px !important; padding: 0 !important;
                    border-radius: 6px !important; display: flex !important;
                    align-items: center !important; justify-content: center !important;
                }
                .emoji-hotbar .ticket-editor__emoji-box .hde-smile { font-size: 16px !important; }
                .emoji-btn {
                    width: 32px; height: 32px; padding: 0; border: 1px solid #e5e7eb;
                    border-radius: 6px; background: #fafafa; cursor: grab;
                    display: flex; align-items: center; justify-content: center;
                    font: inherit; font-size: 16px; transition: .15s ease;
                }
                .emoji-btn:active { cursor: grabbing; }
                .emoji-btn.is-dragging { opacity: .4; }
                .emoji-btn:hover { background: rgba(64,158,255,.15); }
                @keyframes removePulse {
                    0% { box-shadow: 0 0 0 0 rgba(255,0,0,.4); }
                    70% { box-shadow: 0 0 0 6px rgba(255,0,0,0); }
                    100% { box-shadow: 0 0 0 0 rgba(255,0,0,0); }
                }
                .emoji-btn.remove-stage {
                    background: rgba(255,0,0,.15); border-color: rgba(255,0,0,.4);
                    animation: removePulse 1.2s infinite;
                }
            `);
        }

        observeDOM() {
            this.domObserver ||= new MutationObserver(records => {
                if (this.enabled) {
                    if (!this.panel?.isConnected || !this.editor?.isConnected) this.tryMount();
                } else if (records.some(record => [...record.addedNodes].some(node =>
                    node.nodeType === Node.ELEMENT_NODE && (
                        node.matches('.ticket-editor__plugin_emoji') || node.querySelector('.ticket-editor__plugin_emoji')
                    )
                ))) {
                    this.removeNativeEmojiPlugin();
                }
            });
            this.domObserver.observe(document.body, { childList: true, subtree: true });
        }

        removeNativeEmojiPlugin() {
            document.querySelectorAll('.ticket-editor__plugin_emoji').forEach(button => button.remove());
        }

        tryMount() {
            if (!this.enabled || (this.panel?.isConnected && this.editor?.isConnected)) return;
            this.panel?.remove();

            const editor = document.querySelector('.ck-editor__editable[contenteditable="true"]');
            const nativeWrapper = document.querySelector('.ticket-editor__emoji-box') || this.nativeWrapper;
            const wrapper = editor?.closest('.ticket-editor__ckeditor') || editor?.parentNode;
            if (!editor || !nativeWrapper || !wrapper) return;

            this.editorObserver?.disconnect();
            this.editor = editor;
            this.nativeWrapper = nativeWrapper;
            this.wrapper = wrapper;
            this.lastEditorText = editor.textContent || '';

            const panel = document.createElement('div');
            panel.className = 'emoji-hotbar';
            nativeWrapper.style.display = '';
            panel.append(nativeWrapper, ...this.emojis.map(emoji => this.createEmojiButton(emoji)));
            wrapper.prepend(panel);
            this.panel = panel;

            this.removeNativeEmojiPlugin();
            this.observeEditorChanges();
        }

        createEmojiButton(emoji) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'emoji-btn';
            button.textContent = emoji;
            button.dataset.emoji = emoji;
            button.draggable = true;
            button.setAttribute('aria-label', `Эмодзи ${emoji}`);
            button.title = 'Перетащите, чтобы изменить порядок · ПКМ — удалить';

            button.addEventListener('click', () => {
                if (this.activeRemoveBtn) return this.resetRemoveState();
                this.insertEmoji(emoji);
            });
            button.addEventListener('dragstart', event => {
                if (this.activeRemoveBtn) {
                    event.preventDefault();
                    return;
                }
                this.draggedButton = button;
                this.dragMoved = false;
                button.classList.add('is-dragging');
                if (event.dataTransfer) {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', emoji);
                }
            });
            button.addEventListener('dragover', event => {
                const dragged = this.draggedButton;
                if (!dragged || dragged === button || button.parentElement !== this.panel) return;
                event.preventDefault();
                const rect = button.getBoundingClientRect();
                const insertAfter = event.clientX >= rect.left + rect.width / 2;
                if (insertAfter && button.nextElementSibling !== dragged) {
                    button.after(dragged);
                    this.dragMoved = true;
                } else if (!insertAfter && button.previousElementSibling !== dragged) {
                    button.before(dragged);
                    this.dragMoved = true;
                }
            });
            button.addEventListener('dragend', () => {
                button.classList.remove('is-dragging');
                if (this.draggedButton !== button) return;
                this.draggedButton = null;
                if (!this.dragMoved || !this.panel?.isConnected) return;
                this.emojis = Array.from(this.panel.querySelectorAll('.emoji-btn'), item => item.dataset.emoji);
                this.save();
            });
            button.addEventListener('contextmenu', event => {
                event.preventDefault();
                if (this.activeRemoveBtn === button) {
                    this.emojis = this.emojis.filter(item => item !== emoji);
                    this.save();
                    button.remove();
                    this.resetRemoveState();
                    return;
                }
                this.resetRemoveState();
                button.classList.add('remove-stage');
                this.activeRemoveBtn = button;
                this.removeTimeout = setTimeout(() => this.resetRemoveState(), 5000);
            });
            return button;
        }

        resetRemoveState() {
            this.activeRemoveBtn?.classList.remove('remove-stage');
            this.activeRemoveBtn = null;
            clearTimeout(this.removeTimeout);
            this.removeTimeout = null;
        }

        observeEditorChanges() {
            this.editorObserver = new MutationObserver(() => {
                const currentText = this.editor.textContent || '';
                if (currentText === this.lastEditorText) return;
                const addedText = changedText(this.lastEditorText, currentText);
                this.lastEditorText = currentText;

                for (const emoji of extractEmojis(addedText)) {
                    if (this.emojis.includes(emoji)) continue;
                    this.emojis.unshift(emoji);
                    this.save();
                    this.panel.insertBefore(this.createEmojiButton(emoji), this.nativeWrapper.nextSibling);
                }
            });
            this.editorObserver.observe(this.editor, { childList: true, subtree: true, characterData: true });
        }

        insertEmoji(emoji) {
            if (!this.editor) return;
            this.editor.focus();
            this.editor.dispatchEvent(new InputEvent('beforeinput', {
                inputType: 'insertText', data: emoji, bubbles: true, cancelable: true, composed: true
            }));
            document.execCommand('insertText', false, emoji);
            this.editor.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        }

        save() {
            GM_setValue(STORAGE_KEY, this.emojis);
        }
    }

    class NotificationSound {
        constructor() {
            this.moduleEnabled = GM_getValue('est_module_custom_sound_enabled', true) !== false;
            this.sound = GM_getValue('hde_custom_sound_v2', '');
            this.name = GM_getValue('hde_custom_sound_name_v2', '');
            this.volume = Math.max(0, Math.min(1, Number(GM_getValue('hde_custom_sound_volume_v2', 0.7)) || 0));
            this.context = null;
            this.buffer = null;
            this.installInterceptor();
        }

        installInterceptor() {
            const mediaPrototype = (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window).HTMLMediaElement?.prototype;
            if (!mediaPrototype || mediaPrototype.__estSoundPatched) return;
            const originalPlay = mediaPrototype.play;
            mediaPrototype.play = function (...args) {
                const src = [this.src, this.currentSrc, this.getAttribute('src')].filter(Boolean).join(' ');
                const isNotification = /exquisite(?:\.[a-z0-9_-]+)?\.ogg(?:[?#]|$)/i.test(src);
                if (sound.moduleEnabled && sound.sound && isNotification) {
                    document.dispatchEvent(new Event('est-custom-sound-play'));
                    return Promise.resolve();
                }
                return originalPlay.apply(this, args);
            };
            mediaPrototype.__estSoundPatched = true;
            document.addEventListener('est-custom-sound-play', () => this.play());
        }

        setModuleEnabled(enabled) {
            this.moduleEnabled = enabled;
            GM_setValue('est_module_custom_sound_enabled', enabled);
        }

        bindSettings(page) {
            const file = page.querySelector('#est-sound-file');
            const status = page.querySelector('[data-est-sound-status]');
            const volume = page.querySelector('[data-est-volume]');
            const volumeNumber = page.querySelector('[data-est-volume-number]');
            const showStatus = text => { status.textContent = text; };
            const refreshStatus = () => showStatus(this.name ? `Выбран файл: ${this.name}` : 'Файл не выбран');

            volume.value = String(this.volume);
            volumeNumber.textContent = `${Math.round(this.volume * 100)}%`;
            refreshStatus();
            page.querySelector('[data-est-sound-select]').addEventListener('click', () => file.click());
            file.addEventListener('change', () => {
                const audioFile = file.files?.[0];
                if (!audioFile) return;
                if (audioFile.size > 8 * 1024 * 1024) {
                    showStatus('Файл должен быть меньше 8 МБ');
                    file.value = '';
                    return;
                }
                const reader = new FileReader();
                reader.onerror = () => showStatus('Не удалось прочитать файл');
                reader.onload = () => {
                    this.sound = String(reader.result || '');
                    this.name = audioFile.name;
                    this.buffer = null;
                    GM_setValue('hde_custom_sound_v2', this.sound);
                    GM_setValue('hde_custom_sound_name_v2', this.name);
                    refreshStatus();
                    this.play();
                };
                reader.readAsDataURL(audioFile);
            });
            volume.addEventListener('input', () => {
                this.volume = Number(volume.value);
                volumeNumber.textContent = `${Math.round(this.volume * 100)}%`;
                GM_setValue('hde_custom_sound_volume_v2', this.volume);
            });
            page.querySelector('[data-est-sound-test]').addEventListener('click', async () => {
                if (!this.sound) return showStatus('Сначала выбери аудиофайл');
                if (await this.play()) showStatus(`Проверка: ${this.name || 'свой звук'}`);
                else showStatus('Не удалось воспроизвести файл');
            });
            page.querySelector('[data-est-sound-reset]').addEventListener('click', () => {
                this.sound = '';
                this.name = '';
                this.buffer = null;
                file.value = '';
                GM_deleteValue('hde_custom_sound_v2');
                GM_deleteValue('hde_custom_sound_name_v2');
                GM_deleteValue('hde_custom_sound_enabled_v2');
                showStatus('Восстановлен стандартный звук Eddy');
            });
        }

        async play() {
            if (!this.sound) return false;
            try {
                const AudioContextClass = window.AudioContext || window.webkitAudioContext;
                if (!AudioContextClass) return false;
                this.context ||= new AudioContextClass();
                if (this.context.state === 'suspended') await this.context.resume();
                if (!this.buffer) {
                    const encoded = this.sound.slice(this.sound.indexOf(',') + 1);
                    const binary = atob(encoded);
                    const bytes = new Uint8Array(binary.length);
                    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
                    this.buffer = await this.context.decodeAudioData(bytes.buffer);
                }
                const source = this.context.createBufferSource();
                const gain = this.context.createGain();
                source.buffer = this.buffer;
                gain.gain.value = this.volume;
                source.connect(gain);
                gain.connect(this.context.destination);
                source.start();
                return true;
            } catch (error) {
                console.error('[EST Sound]', error);
                this.buffer = null;
                return false;
            }
        }
    }

    const sound = new NotificationSound();

    class TicketColorModule {
        constructor() {
            this.enabled = GM_getValue('est_module_ticket_colors_enabled', true) !== false;
            this.colors = GM_getValue('est_ticket_colors_palette', ['#f56c6c', '#e6a23c', '#67c23a', '#409eff', '#9b59b6']);
            this.assignments = GM_getValue('est_ticket_colors_assignments', {});
            this.brightness = Math.max(5, Math.min(60, Number(GM_getValue('est_ticket_colors_brightness', 22)) || 22));
            this.renderScheduled = false;
            this.installStyles();
            this.observe();
        }

        installStyles() {
            GM_addStyle(`
                .ticket-list-column-title__right.est-ticket-color-title-host { max-width: 108px !important; min-width: max-content !important; flex-shrink: 0 !important; overflow: visible !important; white-space: nowrap !important; }
                .est-ticket-color-trigger { appearance: none !important; position: static !important; transform: none !important; vertical-align: middle !important; flex: none !important; box-sizing: border-box !important; display: inline-flex !important; align-items: center !important; justify-content: center !important; width: 18px !important; min-width: 18px !important; height: 18px !important; margin: 0 0 0 4px !important; padding: 0 !important; border: 1px solid #dcdfe6 !important; border-radius: 4px !important; background: #fff !important; cursor: pointer !important; box-shadow: none !important; }
                .est-ticket-color-trigger::before { content: ''; display: block; width: 8px; height: 8px; box-sizing: border-box; border: 1px solid #aeb4bc; border-radius: 50%; background: var(--est-mark-color, transparent); }
                .est-ticket-color-trigger:hover { border-color: #23869b !important; box-shadow: 0 0 0 2px #23869b22 !important; }
                .est-ticket-color-trigger[hidden] { display: none !important; }
                .est-ticket-color-chip-host { display: flex !important; align-items: center !important; gap: 6px !important; width: 100% !important; margin-bottom: 5px !important; }
                .est-ticket-color-chip-host > .ticket-plugins__button { flex: 1 1 auto !important; min-width: 0 !important; margin-bottom: 0 !important; }
                .est-ticket-color-sidebar-trigger { appearance: none !important; display: inline-flex !important; flex: 0 0 24px !important; align-items: center !important; justify-content: center !important; width: 24px !important; min-width: 24px !important; height: 24px !important; min-height: 24px !important; margin: 0 !important; padding: 0 !important; box-sizing: border-box !important; border: 1px solid transparent !important; border-radius: 6px !important; background: transparent !important; color: inherit !important; cursor: pointer !important; box-shadow: none !important; }
                .est-ticket-color-sidebar-trigger::before { content: ''; display: block; width: 9px; height: 9px; border: 1px solid #aeb4bc; border-radius: 50%; background: var(--est-mark-color, transparent); opacity: .7; transition: opacity .15s ease, transform .15s ease; }
                .est-ticket-color-sidebar-trigger:hover,
                .est-ticket-color-sidebar-trigger:focus-visible { border-color: #23869b !important; background: rgba(35,134,155,.12) !important; outline: none !important; }
                .est-ticket-color-sidebar-trigger:hover::before,
                .est-ticket-color-sidebar-trigger:focus-visible::before { opacity: 1; transform: scale(1.12); }
                .est-ticket-color-sidebar-trigger.est-ticket-color-sidebar-marked { background-image: linear-gradient(135deg, var(--est-ticket-sidebar-gradient) 0%, transparent 82%) !important; }
                #ticket-app .ticket-modules.est-ticket-color-module-marked { background-image: linear-gradient(135deg, var(--est-ticket-module-gradient) 0%, transparent 72%) !important; }
                .est-ticket-color-sidebar-trigger[hidden] { display: none !important; }
                .est-ticket-color-tab-trigger { appearance: none !important; display: inline-flex !important; align-items: center !important; justify-content: center !important; width: 17px !important; min-width: 17px !important; height: 17px !important; margin: 0 2px !important; padding: 0 !important; border: 0 !important; border-radius: 4px !important; background: transparent !important; cursor: pointer !important; vertical-align: middle !important; box-shadow: none !important; }
                .est-ticket-color-tab-trigger::before { content: ''; display: block; width: 8px; height: 8px; border: 1px solid #aeb4bc; border-radius: 50%; background: var(--est-mark-color, transparent); }
                .est-ticket-color-tab-trigger:hover { background: rgba(35,134,155,.1) !important; }
                .est-ticket-color-tab-trigger[hidden] { display: none !important; }
                .ticket-tabs {
                    --est-ticket-tab-border: #d3dde5;
                    --est-ticket-mark-fade: #ffffff;
                    align-items: stretch !important;
                }
                html[data-est-theme="dark"] .ticket-tabs {
                    --est-ticket-tab-border: var(--est-theme-border);
                    --est-ticket-mark-fade: var(--est-theme-raised);
                }
                .ticket-tabs .ticket-tabs__tab,
                .ticket-tabs__show-more-popper .ticket-tabs__more-tab,
                .ticket-tabs__show-more-popper .ticket-tabs__tab {
                    box-sizing: border-box !important;
                    height: 32px !important;
                    min-height: 32px !important;
                    border: 1px solid var(--est-ticket-tab-border) !important;
                }
                .ticket-tabs .ticket-tabs__tab {
                    padding-left: 10px !important;
                }
                .ticket-tabs .ticket-tabs__tab + .ticket-tabs__tab {
                    margin-left: -1px !important;
                }
                .ticket-tabs .ticket-tabs__tab.est-ticket-color-tab-marked,
                .ticket-tabs__show-more-popper .ticket-tabs__more-tab.est-ticket-color-tab-marked,
                .ticket-tabs__show-more-popper .ticket-tabs__tab.est-ticket-color-tab-marked {
                    border-color: var(--est-ticket-tab-border) !important;
                }
                html:not([data-est-theme="dark"]) .ticket-tabs .ticket-tabs__tab_active,
                html:not([data-est-theme="dark"]) .ticket-tabs .ticket-tabs__more-tab_active {
                    border-color: #23869b !important;
                }
                html[data-est-theme="dark"] .ticket-tabs .ticket-tabs__tab_active,
                html[data-est-theme="dark"] .ticket-tabs .ticket-tabs__more-tab_active {
                    border-color: var(--est-theme-accent) !important;
                }
                .ticket-tabs .ticket-tabs__tab:focus-visible,
                .ticket-tabs__show-more-popper .ticket-tabs__more-tab:focus-visible,
                .ticket-tabs__show-more-popper .ticket-tabs__tab:focus-visible {
                    outline: 2px solid #23869b !important;
                    outline-offset: -2px !important;
                }
                .el-table__body tr.est-ticket-color-marked > td { background-image: linear-gradient(90deg, var(--est-ticket-mark-gradient)) !important; background-size: var(--est-ticket-mark-width) 100% !important; background-position: var(--est-ticket-mark-offset, 0px) 0 !important; background-repeat: no-repeat !important; background-origin: border-box !important; background-clip: border-box !important; }
                .ticket-tabs .ticket-tabs__tab.est-ticket-color-tab-marked,
                .ticket-tabs__show-more-popper .ticket-tabs__more-tab.est-ticket-color-tab-marked,
                .ticket-tabs__show-more-popper .ticket-tabs__tab.est-ticket-color-tab-marked { background-image: linear-gradient(90deg, var(--est-ticket-tab-gradient)) !important; background-color: transparent !important; }
                .ticket-tabs .ticket-tabs__tab.est-ticket-color-tab-marked,
                .ticket-tabs .ticket-tabs__tab.est-ticket-color-tab-marked .ticket-tabs__tab-name,
                .ticket-tabs .ticket-tabs__tab.est-ticket-color-tab-marked .ticket-tabs__tab-remove,
                .ticket-tabs .ticket-tabs__tab.est-ticket-color-tab-marked .ticket-tabs__tab-remove i,
                .ticket-tabs__show-more-popper .ticket-tabs__more-tab.est-ticket-color-tab-marked,
                .ticket-tabs__show-more-popper .ticket-tabs__more-tab.est-ticket-color-tab-marked .ticket-tabs__tab-name,
                .ticket-tabs__show-more-popper .ticket-tabs__more-tab.est-ticket-color-tab-marked .ticket-tabs__tab-remove,
                .ticket-tabs__show-more-popper .ticket-tabs__more-tab.est-ticket-color-tab-marked .ticket-tabs__tab-remove i,
                .ticket-tabs__show-more-popper .ticket-tabs__tab.est-ticket-color-tab-marked,
                .ticket-tabs__show-more-popper .ticket-tabs__tab.est-ticket-color-tab-marked .ticket-tabs__tab-name,
                .ticket-tabs__show-more-popper .ticket-tabs__tab.est-ticket-color-tab-marked .ticket-tabs__tab-remove,
                .ticket-tabs__show-more-popper .ticket-tabs__tab.est-ticket-color-tab-marked .ticket-tabs__tab-remove i { color: var(--est-ticket-tab-text) !important; }
                .est-ticket-color-popup { position: fixed !important; z-index: 2147483001 !important; display: flex !important; align-items: center !important; gap: 6px !important; padding: 8px !important; border: 1px solid #dcdfe6 !important; border-radius: 6px !important; background: #fff !important; box-shadow: 0 2px 12px #0002 !important; visibility: visible; }
                .est-ticket-color-popup--tab { gap: 4px !important; padding: 5px !important; border-radius: 5px !important; }
                .est-ticket-color-swatch { flex: none !important; width: 20px !important; height: 20px !important; padding: 0 !important; border: 1px solid #c0c4cc !important; border-radius: 5px !important; box-shadow: 0 0 0 2px #fff !important; outline: 1px solid #dcdfe6 !important; cursor: pointer !important; }
                .est-ticket-color-popup--tab .est-ticket-color-swatch,
                .est-ticket-color-popup--tab .est-ticket-color-clear { width: 16px !important; height: 16px !important; border-radius: 4px !important; }
                .est-ticket-color-popup--tab .est-ticket-color-clear { font-size: 13px !important; line-height: 13px !important; }
                .est-ticket-color-clear { flex: none !important; width: 20px !important; height: 20px !important; padding: 0 !important; border: 1px solid #dcdfe6 !important; border-radius: 4px !important; background: #fff !important; color: #606266 !important; font-size: 16px !important; line-height: 16px !important; cursor: pointer !important; }
                html:not([data-est-theme="dark"]) .est-ticket-color-sidebar-trigger { border-color: #b9c6d1 !important; background-color: rgba(255,255,255,.82) !important; }
                html:not([data-est-theme="dark"]) .est-ticket-color-sidebar-trigger::before { border-color: #708392; background: var(--est-mark-color, #e6edf2); }
                html:not([data-est-theme="dark"]) .est-ticket-color-tab-trigger { border: 1px solid #c4d0da !important; background-color: rgba(255,255,255,.72) !important; }
            `);
        }

        observe() {
            const relevant = '.ticket-list-column-title, .ticket-tabs, .ticket-tabs__show-more-popper, .ticket-audit, .ticket-modules, .ticket-plugins, [data-doks-launcher]';
            this.observer = new MutationObserver(records => {
                if (mutationsTouch(records, relevant)) this.scheduleRenderRows();
            });
            this.observer.observe(document.body, { childList: true, subtree: true });
            this.themeObserver = new MutationObserver(records => {
                if (records.some(record => record.attributeName === 'data-est-theme')) this.scheduleRenderRows();
            });
            this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-est-theme'] });
            window.addEventListener('resize', () => this.scheduleRenderRows(), { passive: true });
            document.addEventListener('click', event => {
                if (!event.target.closest('.est-ticket-color-popup,.est-ticket-color-trigger,.est-ticket-color-tab-trigger,.est-ticket-color-sidebar-trigger')) this.closePopup();
            });
            this.renderRows();
        }

        scheduleRenderRows() {
            if (this.renderScheduled) return;
            this.renderScheduled = true;
            window.requestAnimationFrame(() => {
                this.renderScheduled = false;
                this.renderRows();
            });
        }

        setEnabled(enabled) {
            this.enabled = enabled;
            GM_setValue('est_module_ticket_colors_enabled', enabled);
            this.renderRows();
        }

        renderRows() {
            const rows = document.querySelectorAll('.el-table__body tr.el-table__row');
            for (const row of rows) {
                const link = row.querySelector('.ticket-list-column-title a[href*="/ticket/"]');
                const id = link?.href.match(/\/ticket\/(\d+)/)?.[1];
                if (!id) continue;
                let button = row.querySelector('.est-ticket-color-trigger');
                const titleRight = row.querySelector('.ticket-list-column-title__right');
                if (!titleRight) continue;
                if (button?.parentElement && button.parentElement !== titleRight) {
                    button.parentElement.classList.remove('est-ticket-color-title-host');
                }
                titleRight.classList.add('est-ticket-color-title-host');
                if (!button) {
                    button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'est-ticket-color-trigger';
                }
                if (button.type !== 'button') button.type = 'button';
                if (button.title !== 'Цветовая метка заявки') button.title = 'Цветовая метка заявки';
                if (button.getAttribute('aria-label') !== 'Цветовая метка заявки') button.setAttribute('aria-label', 'Цветовая метка заявки');
                if (button.textContent) button.textContent = '';
                button.onclick = event => {
                    event.preventDefault();
                    event.stopPropagation();
                    this.openPopup(button, row, id);
                };
                const postCount = titleRight?.querySelector('.ticket-list-column-title__post-count');
                const misplaced = postCount
                    ? postCount.nextElementSibling !== button
                    : button.parentElement !== titleRight || button !== titleRight.lastElementChild;
                if (button.parentElement !== titleRight || misplaced) {
                    if (postCount) postCount.insertAdjacentElement('afterend', button);
                    else titleRight.append(button);
                }
                if (button.hidden !== !this.enabled) button.hidden = !this.enabled;
                const markColor = this.assignments[id] || 'transparent';
                if (button.style.getPropertyValue('--est-mark-color') !== markColor) button.style.setProperty('--est-mark-color', markColor);
                this.applyRow(row, id);
            }
            this.renderTabs();
            this.renderTicketSidebar();
        }

        getCurrentTicketId() {
            return location.pathname.match(/\/ticket\/(\d+)/)?.[1] || null;
        }

        renderTicketSidebar() {
            const id = this.getCurrentTicketId();
            const modules = Array.from(document.querySelectorAll('#ticket-app .ticket-modules'))
                .find(element => element.querySelector('.ticket-plugins'));
            const doksButton = modules?.querySelector('button[data-doks-launcher], .ticket-plugins__button[title="Докс"]');
            const doksWrap = doksButton?.closest('.ticket-plugins__button-wrap');
            let button = document.querySelector('#ticket-app .est-ticket-color-sidebar-trigger');
            if (!modules || !doksButton || !doksWrap || !id || !this.enabled) {
                button?.remove();
                modules?.classList.remove('est-ticket-color-module-marked');
                modules?.style.removeProperty('--est-ticket-module-gradient');
                doksWrap?.classList.remove('est-ticket-color-chip-host');
                return;
            }
            if (!button) {
                button = document.createElement('button');
                button.type = 'button';
                button.className = 'el-button el-button--default el-button--mini est-ticket-color-sidebar-trigger';
                button.title = 'Цвет';
                button.setAttribute('aria-label', 'Выбрать цвет заявки');
            }
            button.onclick = event => {
                event.preventDefault();
                event.stopPropagation();
                this.openPopup(button, null, id);
            };
            doksWrap.classList.add('est-ticket-color-chip-host');
            if (button.parentElement !== doksWrap) doksWrap.append(button);
            const markColor = this.enabled ? this.assignments[id] : null;
            const rgb = markColor && this.hexToRgb(markColor);
            if (rgb) {
                button.classList.add('est-ticket-color-sidebar-marked');
                button.style.setProperty('--est-mark-color', markColor);
                button.style.setProperty('--est-ticket-sidebar-gradient', `rgba(${rgb.r},${rgb.g},${rgb.b},.34)`);
                modules.classList.add('est-ticket-color-module-marked');
                modules.style.setProperty('--est-ticket-module-gradient', `rgba(${rgb.r},${rgb.g},${rgb.b},.38)`);
            } else {
                button.classList.remove('est-ticket-color-sidebar-marked');
                button.style.removeProperty('--est-mark-color');
                button.style.removeProperty('--est-ticket-sidebar-gradient');
                modules.classList.remove('est-ticket-color-module-marked');
                modules.style.removeProperty('--est-ticket-module-gradient');
            }
        }

        ensureTabTrigger(element, tab) {
            if (!element) return;
            let button = element.querySelector('.est-ticket-color-tab-trigger');
            if (!tab || tab.type !== 'ticket' || !tab.id) {
                button?.remove();
                return;
            }
            if (!button) {
                button = document.createElement('button');
                button.type = 'button';
                button.className = 'est-ticket-color-tab-trigger';
                button.title = 'Цветовая метка заявки';
                button.setAttribute('aria-label', 'Цветовая метка заявки');
                button.innerHTML = '';
            }
            const ticketId = String(tab.id);
            button.onclick = event => {
                event.preventDefault();
                event.stopPropagation();
                this.openPopup(button, null, ticketId, { direction: 'down', compact: true });
            };
            const remove = element.querySelector('.ticket-tabs__tab-remove');
            if (remove) {
                if (remove.previousElementSibling !== button) remove.before(button);
            } else if (button.parentElement !== element) {
                element.append(button);
            }
            button.hidden = !this.enabled;
            const markColor = this.assignments[ticketId] || 'transparent';
            if (button.style.getPropertyValue('--est-mark-color') !== markColor) button.style.setProperty('--est-mark-color', markColor);
        }

        renderTabs() {
            const roots = document.querySelectorAll('.ticket-topbar__tabs .ticket-tabs, .ticket-tabs');
            const root = Array.from(roots).find(element => Array.isArray(element.__vue__?.ticketTabs));
            const vm = root?.__vue__;
            if (!vm) return;

            const paintTab = (element, tab) => {
                this.ensureTabTrigger(element, tab);
                if (!element || !tab || tab.type !== 'ticket') {
                    element?.classList.remove('est-ticket-color-tab-marked');
                    element?.style.removeProperty('--est-ticket-tab-gradient');
                    element?.style.removeProperty('--est-ticket-tab-text');
                    return;
                }
                const color = this.enabled ? this.assignments[String(tab.id)] : null;
                const rgb = color && this.hexToRgb(color);
                if (!rgb) {
                    element.classList.remove('est-ticket-color-tab-marked');
                    element.style.removeProperty('--est-ticket-tab-gradient');
                    element.style.removeProperty('--est-ticket-tab-text');
                    return;
                }
                const alpha = this.brightness / 100;
                if (!element.classList.contains('est-ticket-color-tab-marked')) element.classList.add('est-ticket-color-tab-marked');
                const gradient = `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha}) 0%, var(--est-ticket-mark-fade) 100%`;
                if (element.style.getPropertyValue('--est-ticket-tab-gradient') !== gradient) {
                    element.style.setProperty('--est-ticket-tab-gradient', gradient);
                }
                const textColor = this.getReadableTextColor(rgb);
                if (element.style.getPropertyValue('--est-ticket-tab-text') !== textColor) {
                    element.style.setProperty('--est-ticket-tab-text', textColor);
                }
            };

            const visibleTabs = Array.isArray(vm.tabsList) ? vm.tabsList : vm.ticketTabs.slice(0, vm.maxTabs);
            const visibleElements = Array.from(root.children).filter(element => element.classList.contains('ticket-tabs__tab'));
            visibleElements.forEach((element, index) => paintTab(element, visibleTabs[index]));

            const overflowTabs = Array.isArray(vm.overflowTabs) ? vm.overflowTabs : vm.ticketTabs.slice(visibleTabs.length);
            const overflowElements = document.querySelectorAll('.ticket-tabs__show-more-popper .ticket-tabs__more-tab, .ticket-tabs__show-more-popper .ticket-tabs__tab');
            Array.from(overflowElements).forEach((element, index) => paintTab(element, overflowTabs[index]));
        }

        applyRow(row, id) {
            const color = this.enabled ? this.assignments[id] : null;
            if (!color) {
                row.classList.remove('est-ticket-color-marked');
                row.style.removeProperty('--est-ticket-mark-width');
                row.style.removeProperty('--est-ticket-mark-gradient');
                for (const cell of row.children) cell.style.removeProperty('--est-ticket-mark-offset');
                return;
            }
            const rgb = this.hexToRgb(color);
            if (!rgb) return;
            const rowRect = row.getBoundingClientRect();
            const cellOffsets = Array.from(row.children, cell => [
                cell,
                `${rowRect.left - cell.getBoundingClientRect().left}px`
            ]);
            const markWidth = `${rowRect.width}px`;
            if (row.style.getPropertyValue('--est-ticket-mark-width') !== markWidth) {
                row.style.setProperty('--est-ticket-mark-width', markWidth);
            }
            for (const [cell, offset] of cellOffsets) {
                if (cell.style.getPropertyValue('--est-ticket-mark-offset') !== offset) {
                    cell.style.setProperty('--est-ticket-mark-offset', offset);
                }
            }
            const alpha = this.brightness / 100;
            if (!row.classList.contains('est-ticket-color-marked')) row.classList.add('est-ticket-color-marked');
            const gradient = `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha}) 0%, var(--est-ticket-mark-fade, #fff) 100%`;
            if (row.style.getPropertyValue('--est-ticket-mark-gradient') !== gradient) {
                row.style.setProperty('--est-ticket-mark-gradient', gradient);
            }
        }

        openPopup(button, row, id, options = {}) {
            this.closePopup();
            const popup = document.createElement('div');
            popup.className = `est-ticket-color-popup${options.compact ? ' est-ticket-color-popup--tab' : ''}`;
            popup.setAttribute('role', 'menu');
            const rect = button.getBoundingClientRect();
            popup.style.visibility = 'hidden';
            popup.style.left = '0px';
            popup.style.top = '0px';
            this.colors.forEach(color => {
                const swatch = document.createElement('button');
                swatch.type = 'button';
                swatch.className = 'est-ticket-color-swatch';
                swatch.style.backgroundColor = color;
                swatch.title = color;
                swatch.addEventListener('click', event => {
                    event.stopPropagation();
                    this.assignments[id] = color;
                    GM_setValue('est_ticket_colors_assignments', this.assignments);
                    this.renderRows();
                    this.closePopup();
                });
                popup.append(swatch);
            });
            const clear = document.createElement('button');
            clear.type = 'button';
            clear.className = 'est-ticket-color-clear';
            clear.textContent = '×';
            clear.title = 'Убрать цвет';
            clear.addEventListener('click', event => {
                event.stopPropagation();
                delete this.assignments[id];
                GM_setValue('est_ticket_colors_assignments', this.assignments);
                this.renderRows();
                this.closePopup();
            });
            popup.append(clear);
            document.body.append(popup);
            const popupRect = popup.getBoundingClientRect();
            const gap = 8;
            const margin = 8;
            let left;
            let top;
            if (options.direction === 'down') {
                left = Math.max(margin, Math.min(innerWidth - popupRect.width - margin, rect.left));
                const below = rect.bottom + gap;
                top = below + popupRect.height <= innerHeight - margin
                    ? below
                    : Math.max(margin, rect.top - popupRect.height - gap);
            } else {
                const leftCandidate = rect.left - popupRect.width - gap;
                const rightCandidate = rect.right + gap;
                left = leftCandidate >= margin
                    ? leftCandidate
                    : Math.min(rightCandidate, innerWidth - popupRect.width - margin);
                top = Math.max(margin, Math.min(innerHeight - popupRect.height - margin,
                    rect.top + (rect.height - popupRect.height) / 2));
            }
            popup.style.left = `${Math.max(margin, left)}px`;
            popup.style.top = `${top}px`;
            popup.style.visibility = '';
            this.popup = popup;
        }

        closePopup() {
            this.popup?.remove();
            this.popup = null;
        }

        hexToRgb(hex) {
            const match = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex);
            return match ? { r: parseInt(match[1], 16), g: parseInt(match[2], 16), b: parseInt(match[3], 16) } : null;
        }

        getReadableTextColor(rgb, opacity = this.brightness / 100) {
            const alpha = Math.max(0, Math.min(1, opacity));
            const base = document.documentElement.dataset.estTheme === 'dark'
                ? { r: 32, g: 43, b: 56 }
                : { r: 255, g: 255, b: 255 };
            const channel = (value, background) => (value * alpha) + (background * (1 - alpha));
            const red = channel(rgb.r, base.r) / 255;
            const green = channel(rgb.g, base.g) / 255;
            const blue = channel(rgb.b, base.b) / 255;
            const linear = value => value <= .03928 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
            const luminance = (linear(red) * .2126) + (linear(green) * .7152) + (linear(blue) * .0722);
            const contrastDark = (luminance + .05) / .05;
            const contrastLight = 1.05 / (luminance + .05);
            return contrastDark >= contrastLight ? '#17212b' : '#f8fafc';
        }

        bindSettings(page) {
            const toggle = page.querySelector('[data-est-ticket-colors]');
            const palette = page.querySelector('[data-est-ticket-palette]');
            const picker = page.querySelector('[data-est-ticket-color-picker]');
            const brightness = page.querySelector('[data-est-ticket-brightness]');
            const brightnessValue = page.querySelector('[data-est-ticket-brightness-value]');
            const renderPalette = () => {
                palette.replaceChildren();
                this.colors.forEach(color => {
                    const swatch = document.createElement('button');
                    swatch.type = 'button';
                    swatch.className = 'est-ticket-color-swatch';
                    swatch.style.backgroundColor = color;
                    swatch.title = `${color} · ПКМ — удалить`;
                    swatch.addEventListener('click', () => { picker.value = color; });
                    swatch.addEventListener('contextmenu', event => {
                        event.preventDefault();
                        if (this.colors.length < 2) return;
                        this.colors = this.colors.filter(item => item !== color);
                        GM_setValue('est_ticket_colors_palette', this.colors);
                        renderPalette();
                    });
                    palette.append(swatch);
                });
                const add = document.createElement('label');
                add.className = 'est-ticket-color-plus';
                add.textContent = '+';
                add.title = 'Добавить цвет';
                add.append(picker);
                palette.append(add);
            };
            toggle.checked = this.enabled;
            toggle.addEventListener('change', () => {
                this.setEnabled(toggle.checked);
            });
            brightness.value = String(this.brightness);
            brightnessValue.textContent = `${this.brightness}%`;
            brightness.addEventListener('input', () => {
                this.brightness = Number(brightness.value);
                brightnessValue.textContent = `${this.brightness}%`;
                GM_setValue('est_ticket_colors_brightness', this.brightness);
                this.renderRows();
            });
            picker.value = '#409eff';
            picker.addEventListener('change', () => {
                if (this.colors.includes(picker.value)) return;
                this.colors.push(picker.value);
                GM_setValue('est_ticket_colors_palette', this.colors);
                renderPalette();
            });
            renderPalette();
        }
    }

    class DarkTheme {
        constructor() {
            this.enabled = GM_getValue('est_module_dark_theme_enabled', false) === true;
            this.frameListeners = new WeakSet();
            this.frameDocumentObservers = new WeakMap();
            this.frameObserver = null;
            this.installStyles();
            this.apply();
            this.observeFrames();
        }

        installStyles() {
            this.frameStyles = `
                html[data-est-theme="dark"],
                html[data-est-theme="dark"] body {
                    color-scheme: dark !important;
                    color: #e7edf4 !important;
                    background: #121820 !important;
                }
                html[data-est-theme="dark"] .app,
                html[data-est-theme="dark"] .layout,
                html[data-est-theme="dark"] .conversation {
                    color: #e7edf4 !important;
                    background: #121820 !important;
                }
                html[data-est-theme="dark"] .app .header,
                html[data-est-theme="dark"] .app .sidebar,
                html[data-est-theme="dark"] .app #dialog-sidebar,
                html[data-est-theme="dark"] .app [data-sidebar],
                html[data-est-theme="dark"] .app .dialogs,
                html[data-est-theme="dark"] .app .composer-area {
                    color: #e7edf4 !important;
                    background: #19222d !important;
                    border-color: #3c4855 !important;
                }
                html[data-est-theme="dark"] .app .chat,
                html[data-est-theme="dark"] .app .chat > h2,
                html[data-est-theme="dark"] .app .history-tabs,
                html[data-est-theme="dark"] .app .history-thread,
                html[data-est-theme="dark"] .app .history-access {
                    color: #e7edf4 !important;
                    background: #121820 !important;
                    border-color: #3c4855 !important;
                }
                html[data-est-theme="dark"] .app .sidebar-heading,
                html[data-est-theme="dark"] .app #dialog-sidebar,
                html[data-est-theme="dark"] .app [data-sidebar],
                html[data-est-theme="dark"] .app .dialog-row,
                html[data-est-theme="dark"] .app .dialog-item,
                html[data-est-theme="dark"] .app .history-card,
                html[data-est-theme="dark"] .app .history-pane,
                html[data-est-theme="dark"] .app .history-sidebar {
                    color: #c4ced9 !important;
                    background: #202b38 !important;
                    border-color: #3c4855 !important;
                }
                html[data-est-theme="dark"] .app .dialog-row:hover,
                html[data-est-theme="dark"] .app .dialog-item:hover { background: #293747 !important; color: #e7edf4 !important; }
                html[data-est-theme="dark"] .app .dialog-row.main-dialog,
                html[data-est-theme="dark"] .app .dialog-row.is-active { background: #263b4b !important; color: #f3f7fb !important; }
                html[data-est-theme="dark"] .app .message.question {
                    color: #e7edf4 !important;
                    background: #263747 !important;
                    border: 1px solid #465667 !important;
                }
                html[data-est-theme="dark"] .app .message.answer,
                html[data-est-theme="dark"] .app .answer-markdown,
                html[data-est-theme="dark"] .app .answer-markdown p { color: #e7edf4 !important; }
                html[data-est-theme="dark"] .app .composer,
                html[data-est-theme="dark"] .app .history-field,
                html[data-est-theme="dark"] .app .history-card,
                html[data-est-theme="dark"] .app .history-grant-row,
                html[data-est-theme="dark"] .app .history-directory,
                html[data-est-theme="dark"] .app dialog {
                    color: #e7edf4 !important;
                    background: #19222d !important;
                    border-color: #3c4855 !important;
                }
                html[data-est-theme="dark"] .app .answer-markdown a { color: #75c4f4 !important; }
                html[data-est-theme="dark"] .app .answer-actions,
                html[data-est-theme="dark"] .app .composer-controls { color: #b6c0cc !important; }
                html[data-est-theme="dark"] .app .composer,
                html[data-est-theme="dark"] .app .composer textarea,
                html[data-est-theme="dark"] .app input,
                html[data-est-theme="dark"] .app textarea {
                    color: #e7edf4 !important;
                    background: #151d27 !important;
                    border-color: #65778a !important;
                    caret-color: #e7edf4 !important;
                }
                html[data-est-theme="dark"] .app input::placeholder,
                html[data-est-theme="dark"] .app textarea::placeholder { color: #9aa7b6 !important; }
                html[data-est-theme="dark"] .app button:not(.primary):not(.danger),
                html[data-est-theme="dark"] .app .icon-button {
                    color: #c4ced9 !important;
                    background: #202b38 !important;
                    border-color: #526274 !important;
                }
                html[data-est-theme="dark"] .app button:not(.primary):not(.danger):hover,
                html[data-est-theme="dark"] .app .icon-button:hover { color: #f3f7fb !important; background: #293747 !important; }
                html[data-est-theme="dark"] .app .primary,
                html[data-est-theme="dark"] .app .send-button { color: #fff !important; background: #1d6e80 !important; border-color: #1d6e80 !important; }
                html[data-est-theme="dark"] .app .danger { color: #ffb4b4 !important; background: rgba(245,108,108,.14) !important; border-color: rgba(245,108,108,.42) !important; }
                html[data-est-theme="dark"] .app .notice { color: #f0bf72 !important; background: rgba(230,162,60,.14) !important; border-color: rgba(230,162,60,.36) !important; }
                html[data-est-theme="dark"] .app .resize-handle,
                html[data-est-theme="dark"] .app .sidebar-splitter { background: #3c4855 !important; }
            `;
            this.contactCardStyles = `
                html[data-est-theme="dark"],
                html[data-est-theme="dark"] body {
                    color-scheme: dark !important;
                    color: #e7edf4 !important;
                    background: #151d27 !important;
                    scrollbar-color: #465667 #19222d !important;
                }
                html[data-est-theme="dark"] body,
                html[data-est-theme="dark"] #app,
                html[data-est-theme="dark"] .app,
                html[data-est-theme="dark"] .container,
                html[data-est-theme="dark"] .el-main,
                html[data-est-theme="dark"] .contact-card,
                html[data-est-theme="dark"] .contact-card__body,
                html[data-est-theme="dark"] .contact-card__content,
                html[data-est-theme="dark"] .contact-card__section,
                html[data-est-theme="dark"] .contact-card__tabs,
                html[data-est-theme="dark"] .profile-card,
                html[data-est-theme="dark"] .user-card {
                    color: #e7edf4 !important;
                    background-color: #151d27 !important;
                    border-color: #3c4855 !important;
                }
                html[data-est-theme="dark"] h1,
                html[data-est-theme="dark"] h2,
                html[data-est-theme="dark"] h3,
                html[data-est-theme="dark"] h4,
                html[data-est-theme="dark"] label,
                html[data-est-theme="dark"] p,
                html[data-est-theme="dark"] .el-form-item__label,
                html[data-est-theme="dark"] .el-descriptions__label,
                html[data-est-theme="dark"] .el-descriptions__content,
                html[data-est-theme="dark"] .el-tabs__item,
                html[data-est-theme="dark"] .el-collapse-item__header {
                    color: #c4ced9 !important;
                }
                html[data-est-theme="dark"] body :where(div,span,li,small,strong,em,dt,dd,th,td):not([class*="status"]):not([class*="Status"]):not([class*="el-icon"]):not(.el-tag) {
                    color: #c4ced9 !important;
                }
                html[data-est-theme="dark"] a { color: #75c4f4 !important; }
                html[data-est-theme="dark"] a:hover { color: #a4d9fb !important; }
                html[data-est-theme="dark"] .el-card,
                html[data-est-theme="dark"] .el-tabs__header,
                html[data-est-theme="dark"] .el-tabs__nav,
                html[data-est-theme="dark"] .el-tabs__content,
                html[data-est-theme="dark"] .el-tab-pane,
                html[data-est-theme="dark"] .el-collapse,
                html[data-est-theme="dark"] .el-collapse-item__header,
                html[data-est-theme="dark"] .el-collapse-item__wrap,
                html[data-est-theme="dark"] .el-descriptions__body,
                html[data-est-theme="dark"] .el-descriptions__table,
                html[data-est-theme="dark"] .el-table,
                html[data-est-theme="dark"] .el-table th.el-table__cell,
                html[data-est-theme="dark"] .el-table td.el-table__cell {
                    color: #c4ced9 !important;
                    background: #19222d !important;
                    border-color: #3c4855 !important;
                }
                html[data-est-theme="dark"] .el-tabs__item.is-active {
                    color: #e7edf4 !important;
                    background: #202b38 !important;
                    border-color: #3c4855 !important;
                }
                html[data-est-theme="dark"] .el-tabs__active-bar { background-color: #75c4f4 !important; }
                html[data-est-theme="dark"] .el-tabs__nav-wrap::after { background-color: #3c4855 !important; }
                html[data-est-theme="dark"] a[href^="mailto:"],
                html[data-est-theme="dark"] [class*="email"] {
                    color: #a6e0ff !important;
                }
                html[data-est-theme="dark"] a[href^="mailto:"] {
                    background: #202b38 !important;
                    border: 1px solid #465667 !important;
                    border-radius: 20px !important;
                }
                html[data-est-theme="dark"] .el-button:not(.el-button--primary):not(.el-button--success):not(.el-button--warning):not(.el-button--danger):not(.el-button--text) {
                    color: #d3dce5 !important;
                    background: #202b38 !important;
                    border-color: #526274 !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] .el-button:not(.el-button--primary):hover { background: #293747 !important; border-color: #65778a !important; }
                html[data-est-theme="dark"] .el-button--primary {
                    color: #fff !important;
                    background: #1d6e80 !important;
                    border-color: #1d6e80 !important;
                }
                html[data-est-theme="dark"] body button:not(.primary):not(.danger):not(.el-button--primary):not(.el-button--text) {
                    color: #d3dce5 !important;
                    background: #202b38 !important;
                    border-color: #526274 !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] .el-input__inner,
                html[data-est-theme="dark"] .el-textarea__inner,
                html[data-est-theme="dark"] .el-select .el-input__inner {
                    color: #e7edf4 !important;
                    background: #151d27 !important;
                    border-color: #65778a !important;
                    caret-color: #e7edf4 !important;
                }
                html[data-est-theme="dark"] .el-tag {
                    color: #d3dce5 !important;
                    background: #202b38 !important;
                    border-color: #526274 !important;
                }
                html[data-est-theme="dark"] .el-tag__close { color: #d3dce5 !important; background: #435160 !important; }
                html[data-est-theme="dark"] .el-tag__close:hover { color: #f6f8fa !important; background: #65778a !important; }
                html[data-est-theme="dark"] .el-dialog,
                html[data-est-theme="dark"] .el-popover,
                html[data-est-theme="dark"] .el-select-dropdown,
                html[data-est-theme="dark"] .el-dropdown-menu {
                    color: #e7edf4 !important;
                    background: #202b38 !important;
                    border-color: #465667 !important;
                }
                html[data-est-theme="dark"] *::-webkit-scrollbar { width: 9px; height: 9px; }
                html[data-est-theme="dark"] *::-webkit-scrollbar-track { background: #19222d !important; }
                html[data-est-theme="dark"] *::-webkit-scrollbar-thumb { background: #465667 !important; border: 2px solid #19222d !important; border-radius: 8px; }
                html[data-est-theme="dark"] *::-webkit-scrollbar-thumb:hover { background: #65778a !important; }
            `;
            // Докс рендерится внутри открытого Shadow DOM. Обычные стили страницы
            // туда не проходят, поэтому используем тот же набор стилей с :host.
            this.assistantShadowStyles = this.frameStyles.replace(/html\[data-est-theme="dark"\]/g, ':host');
            GM_addStyle(this.frameStyles);
            GM_addStyle(`
                /* Страница входа загружается до основного интерфейса, поэтому
                   тема применяется к ней тем же сохранённым переключателем. */
                html[data-est-theme="dark"] body:has(#login-app) {
                    color-scheme: dark !important;
                    background: var(--est-theme-page, #121820) !important;
                    color: #e7edf4 !important;
                }
                html[data-est-theme="dark"] #login-app,
                html[data-est-theme="dark"] #login-app .login {
                    color: #e7edf4 !important;
                    background: var(--est-theme-page, #121820) !important;
                    background-image: none !important;
                    filter: none !important;
                }
                html[data-est-theme="dark"] #login-app .login-form {
                    background: #19222d !important;
                    border: 1px solid #3c4855 !important;
                    border-radius: 8px !important;
                    box-shadow: 0 16px 40px rgba(0,0,0,.32) !important;
                }
                html[data-est-theme="dark"] #login-app .login-form__header,
                html[data-est-theme="dark"] #login-app .login-form__body,
                html[data-est-theme="dark"] #login-app .login-form__footer {
                    background: transparent !important;
                    color: #e7edf4 !important;
                }
                html[data-est-theme="dark"] #login-app .login-form__heading,
                html[data-est-theme="dark"] #login-app .login-form__registration {
                    color: #e7edf4 !important;
                }
                html[data-est-theme="dark"] #login-app .login-form__registration span,
                html[data-est-theme="dark"] #login-app .login-form__footer a {
                    color: #75c4f4 !important;
                }
                html[data-est-theme="dark"] #login-app .el-plus-input__wrapper {
                    background: #151d27 !important;
                    border: 1px solid #465667 !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] #login-app .el-plus-input__wrapper:hover,
                html[data-est-theme="dark"] #login-app .el-plus-input__wrapper:focus-within {
                    border-color: #55b4cb !important;
                    box-shadow: 0 0 0 1px #55b4cb !important;
                }
                html[data-est-theme="dark"] #login-app .el-plus-input__inner {
                    color: #e7edf4 !important;
                    background: transparent !important;
                    caret-color: #e7edf4 !important;
                }
                html[data-est-theme="dark"] #login-app .el-plus-input__inner::placeholder {
                    color: #9aa7b6 !important;
                }
                html[data-est-theme="dark"] #login-app .el-plus-input__prefix,
                html[data-est-theme="dark"] #login-app .el-plus-input__suffix,
                html[data-est-theme="dark"] #login-app .el-plus-input__icon {
                    color: #b6c0cc !important;
                }
                html[data-est-theme="dark"] #login-app .el-plus-input__inner:-webkit-autofill {
                    -webkit-text-fill-color: #e7edf4 !important;
                    -webkit-box-shadow: 0 0 0 1000px #151d27 inset !important;
                    caret-color: #e7edf4 !important;
                }
                html[data-est-theme="dark"] #login-app .login-form__remember-me,
                html[data-est-theme="dark"] #login-app .el-plus-switch__label {
                    color: #c4ced9 !important;
                }
                html[data-est-theme="dark"] #login-app .el-plus-switch__core {
                    background: #465667 !important;
                    border-color: #65778a !important;
                }
                html[data-est-theme="dark"] #login-app .el-plus-switch.is-checked .el-plus-switch__core {
                    background: #23869b !important;
                    border-color: #23869b !important;
                }
                html[data-est-theme="dark"] #login-app .el-plus-switch__action {
                    background: #f1f5f9 !important;
                }
                html[data-est-theme="dark"] #login-app .el-plus-button--primary {
                    color: #fff !important;
                    background: #1d6e80 !important;
                    border-color: #1d6e80 !important;
                }
                html[data-est-theme="dark"] #login-app .el-plus-button--primary:hover {
                    background: #23869b !important;
                    border-color: #23869b !important;
                }

                html[data-est-theme="dark"] {
                    color-scheme: dark !important;
                    --menu-background: #24384a !important;
                    --menu-item-background: transparent !important;
                    --menu-item-color-hover: #f3f7fb !important;
                    --menu-item-background-hover: #344f63 !important;
                    --est-theme-page: #121820;
                    --est-theme-surface: #19222d;
                    --est-theme-raised: #202b38;
                    --est-theme-hover: #293747;
                    --est-theme-selected: #263b4b;
                    --est-theme-border: #3c4855;
                    --est-theme-border-strong: #65778a;
                    --est-theme-text: #e7edf4;
                    --est-theme-text-secondary: #b6c0cc;
                    --est-theme-text-muted: #8f9cab;
                    --est-theme-link: #75c4f4;
                    --est-theme-accent: #1d6e80;
                    --est-ticket-mark-fade: transparent;
                    --el-plus-bg-color: #19222d !important;
                    --el-plus-bg-color-page: #121820 !important;
                    --el-plus-bg-color-overlay: #202b38 !important;
                    --el-plus-text-color-primary: #e7edf4 !important;
                    --el-plus-text-color-regular: #c4ced9 !important;
                    --el-plus-text-color-secondary: #9aa7b6 !important;
                    --el-plus-text-color-placeholder: #8593a2 !important;
                    --el-plus-text-color-disabled: #697787 !important;
                    --el-plus-border-color: #344252 !important;
                    --el-plus-border-color-light: #2d3947 !important;
                    --el-plus-border-color-lighter: #283441 !important;
                    --el-plus-border-color-extra-light: #25303c !important;
                    --el-plus-border-color-dark: #65778a !important;
                    --el-plus-border-color-darker: #708195 !important;
                    --el-plus-fill-color: #202b38 !important;
                    --el-plus-fill-color-light: #1e2935 !important;
                    --el-plus-fill-color-lighter: #1b2530 !important;
                    --el-plus-fill-color-extra-light: #19232d !important;
                    --el-plus-fill-color-dark: #293645 !important;
                    --el-plus-fill-color-darker: #303e4d !important;
                    --el-plus-fill-color-blank: #19222d !important;
                    --el-plus-color-primary: #1d6e80 !important;
                    --el-plus-color-primary-light-3: #438b9a !important;
                    --el-plus-color-primary-light-5: #326675 !important;
                    --el-plus-color-primary-light-7: #284b57 !important;
                    --el-plus-color-primary-light-8: #223b45 !important;
                    --el-plus-color-primary-light-9: #1d3038 !important;
                    --el-plus-box-shadow: 0 12px 32px rgba(0,0,0,.28), 0 8px 20px rgba(0,0,0,.22) !important;
                    --el-plus-box-shadow-light: 0 0 12px rgba(0,0,0,.28) !important;
                    --el-plus-box-shadow-lighter: 0 0 6px rgba(0,0,0,.22) !important;
                    --el-plus-box-shadow-dark: 0 16px 48px rgba(0,0,0,.42), 0 12px 32px rgba(0,0,0,.3) !important;
                    --el-plus-mask-color: rgba(7, 11, 16, .86) !important;
                    --el-plus-mask-color-extra-light: rgba(7, 11, 16, .35) !important;
                    --el-bg-color: #19222d !important;
                    --el-bg-color-page: #121820 !important;
                    --el-bg-color-overlay: #202b38 !important;
                    --el-text-color-primary: #e7edf4 !important;
                    --el-text-color-regular: #c4ced9 !important;
                    --el-text-color-secondary: #9aa7b6 !important;
                    --el-text-color-placeholder: #8593a2 !important;
                    --el-text-color-disabled: #697787 !important;
                    --el-border-color: #344252 !important;
                    --el-border-color-light: #2d3947 !important;
                    --el-border-color-lighter: #283441 !important;
                    --el-fill-color: #202b38 !important;
                    --el-fill-color-light: #1e2935 !important;
                    --el-fill-color-lighter: #1b2530 !important;
                    --el-fill-color-blank: #19222d !important;
                    --el-color-primary: #1d6e80 !important;
                    --el-color-primary-light-9: #1d3038 !important;
                    --el-box-shadow-light: 0 0 12px rgba(0,0,0,.28) !important;
                    --el-db-color-primary: #1d6e80 !important;
                    --el-db-color-primary-rgb: 29, 110, 128 !important;
                    --el-db-color-primary-light-3: #438b9a !important;
                    --el-db-color-primary-light-5: #326675 !important;
                    --el-db-color-primary-light-7: #284b57 !important;
                    --el-db-color-primary-light-8: #223b45 !important;
                    --el-db-color-primary-light-9: #1d3038 !important;
                    --el-db-color-primary-dark-2: #175c6c !important;
                    --el-db-bg-color: #19222d !important;
                    --el-db-bg-color-page: #121820 !important;
                    --el-db-bg-color-overlay: #202b38 !important;
                    --el-db-text-color-primary: #e7edf4 !important;
                    --el-db-text-color-regular: #c4ced9 !important;
                    --el-db-text-color-secondary: #9aa7b6 !important;
                    --el-db-text-color-placeholder: #8593a2 !important;
                    --el-db-text-color-disabled: #697787 !important;
                    --el-db-border-color: #3c4b5a !important;
                    --el-db-border-color-light: #344252 !important;
                    --el-db-border-color-lighter: #2d3947 !important;
                    --el-db-border-color-extra-light: #283441 !important;
                    --el-db-border-color-dark: #65778a !important;
                    --el-db-border-color-darker: #708195 !important;
                    --el-db-fill-color: #202b38 !important;
                    --el-db-fill-color-light: #1e2935 !important;
                    --el-db-fill-color-lighter: #1b2530 !important;
                    --el-db-fill-color-extra-light: #19232d !important;
                    --el-db-fill-color-dark: #293645 !important;
                    --el-db-fill-color-darker: #303e4d !important;
                    --el-db-fill-color-blank: #19222d !important;
                    --el-db-disabled-bg-color: #1b2530 !important;
                    --el-db-disabled-text-color: #8593a2 !important;
                    --el-db-disabled-border-color: #344252 !important;
                    --el-db-mask-color: rgba(7,11,16,.86) !important;
                    --el-db-mask-color-extra-light: rgba(7,11,16,.35) !important;
                    --el-db-box-shadow: 0 12px 32px rgba(0,0,0,.28), 0 8px 20px rgba(0,0,0,.22) !important;
                    --el-db-box-shadow-light: 0 0 12px rgba(0,0,0,.28) !important;
                    --el-db-box-shadow-lighter: 0 0 6px rgba(0,0,0,.22) !important;
                    --el-db-box-shadow-dark: 0 16px 48px rgba(0,0,0,.42), 0 12px 32px rgba(0,0,0,.3) !important;
                    --ticket-secondary-button-background-hover: #293747;
                    scrollbar-color: #465667 #19222d;
                }

                html[data-est-theme="dark"],
                html[data-est-theme="dark"] body {
                    color-scheme: dark !important;
                    background: var(--est-theme-page) !important;
                    color: var(--est-theme-text) !important;
                }
                html[data-est-theme="dark"] *::-webkit-scrollbar { width: 9px; height: 9px; }
                html[data-est-theme="dark"] *::-webkit-scrollbar-track { background: #19222d !important; }
                html[data-est-theme="dark"] *::-webkit-scrollbar-thumb {
                    background: #465667 !important;
                    border: 2px solid #19222d !important;
                    border-radius: 8px;
                }
                html[data-est-theme="dark"] *::-webkit-scrollbar-thumb:hover { background: #65778a !important; }

                html[data-est-theme="dark"] .container,
                html[data-est-theme="dark"] .container__sidebar-menu,
                html[data-est-theme="dark"] .container__content,
                html[data-est-theme="dark"] .hde-tickets,
                html[data-est-theme="dark"] #ticket-app,
                html[data-est-theme="dark"] #ticket-app .ticket-container,
                html[data-est-theme="dark"] #ticket-app .ticket-list,
                html[data-est-theme="dark"] #ticket-app .ticket,
                html[data-est-theme="dark"] #ticket-app .ticket-detail,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__messages,
                html[data-est-theme="dark"] #ticket-app .ticket-detail__history {
                    background-color: var(--est-theme-page) !important;
                    color: var(--est-theme-text) !important;
                }
                html[data-est-theme="dark"] .app,
                html[data-est-theme="dark"] .app .header,
                html[data-est-theme="dark"] .app .layout,
                html[data-est-theme="dark"] .app #dialog-sidebar,
                html[data-est-theme="dark"] .app [data-sidebar],
                html[data-est-theme="dark"] .app .chat,
                html[data-est-theme="dark"] .app .conversation,
                html[data-est-theme="dark"] .app .composer-area {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .app .layout,
                html[data-est-theme="dark"] .app .conversation { background-color: var(--est-theme-page) !important; }
                html[data-est-theme="dark"] .app .dialog-row,
                html[data-est-theme="dark"] .app .dialog-item,
                html[data-est-theme="dark"] .app .history-card,
                html[data-est-theme="dark"] .app .history-pane,
                html[data-est-theme="dark"] .app .history-sidebar,
                html[data-est-theme="dark"] .app .composer,
                html[data-est-theme="dark"] .app .composer textarea {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .app .message.question {
                    color: var(--est-theme-text) !important;
                    background-color: #263747 !important;
                    border-color: var(--est-theme-border-strong) !important;
                }
                html[data-est-theme="dark"] .app .answer-markdown a { color: var(--est-theme-link) !important; }
                html[data-est-theme="dark"] .app button:not(.primary):not(.danger),
                html[data-est-theme="dark"] .app .icon-button {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border-strong) !important;
                }
                html[data-est-theme="dark"] .app button:not(.primary):not(.danger):hover,
                html[data-est-theme="dark"] .app .icon-button:hover {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-hover) !important;
                }
                html[data-est-theme="dark"] .app .primary,
                html[data-est-theme="dark"] .app .send-button {
                    color: #fff !important;
                    background-color: var(--est-theme-accent) !important;
                    border-color: var(--est-theme-accent) !important;
                }

                html[data-est-theme="dark"] #ticket-app .ticket-sidebar,
                html[data-est-theme="dark"] #ticket-app .ticket-topbar,
                html[data-est-theme="dark"] #ticket-app .ticket-tabs,
                html[data-est-theme="dark"] #ticket-app .ticket-list__heading,
                html[data-est-theme="dark"] #ticket-app .ticket-detail__title,
                html[data-est-theme="dark"] #ticket-app .ticket-detail__editor,
                html[data-est-theme="dark"] #ticket-app .ticket-editor__with-borders {
                    background-color: var(--est-theme-surface) !important;
                    color: var(--est-theme-text) !important;
                    border-color: var(--est-theme-border) !important;
                }

                /* Navigation rail and its profile menu use separate app components. */
                html[data-est-theme="dark"] .menu,
                html[data-est-theme="dark"] .menu__items,
                html[data-est-theme="dark"] .menu__items_bottom,
                html[data-est-theme="dark"] .menu-plugins__background {
                    background-color: #24384a !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .menu__item {
                    color: var(--est-theme-text-secondary) !important;
                    transition: background-color .15s ease, color .15s ease;
                }
                html[data-est-theme="dark"] .menu__item .menu__item-icon,
                html[data-est-theme="dark"] .menu__item .menu__item-name { color: inherit !important; }
                html[data-est-theme="dark"] .menu__item:hover,
                html[data-est-theme="dark"] .menu__item.is-active {
                    color: #f3f7fb !important;
                    background-color: #344f63 !important;
                }
                html[data-est-theme="dark"] .menu a.menu__item:focus,
                html[data-est-theme="dark"] .menu a.menu__item:focus:not(:focus-visible) {
                    outline: 0 !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] .menu__item_profile { border-top-color: var(--est-theme-border) !important; }
                html[data-est-theme="dark"] .contact-card-drawer__panel {
                    color: var(--est-theme-text) !important;
                    background: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                    box-shadow: -12px 0 36px rgba(0,0,0,.32) !important;
                }
                html[data-est-theme="dark"] .contact-card-drawer__iframe {
                    display: block;
                    background: var(--est-theme-surface) !important;
                    border: 0 !important;
                }
                html[data-est-theme="dark"] .contact-card-drawer__close {
                    color: var(--est-theme-text-secondary) !important;
                    background: var(--est-theme-raised) !important;
                    border: 1px solid var(--est-theme-border-strong) !important;
                    border-radius: 50% !important;
                    box-shadow: 0 2px 8px rgba(0,0,0,.25) !important;
                }
                html[data-est-theme="dark"] .contact-card-drawer__close:hover {
                    color: var(--est-theme-text) !important;
                    background: var(--est-theme-hover) !important;
                    border-color: var(--est-theme-link) !important;
                }

                /* Filter sidebar keeps the site's semantic filter colors, but not near-black user names. */
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filters-block,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__user-block,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__container {
                    background-color: var(--est-theme-surface) !important;
                    color: var(--est-theme-text-secondary) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-count,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__heading-text,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__toggle-button {
                    color: var(--est-theme-text-secondary) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="rgb(17, 18, 17)"],
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="rgb(16, 16, 17)"],
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="rgb(22, 23, 23)"],
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="rgb(9, 9, 9)"],
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="17,18,17"],
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="color: rgb(17"],
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="rgb(0, 0, 0)"],
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="color: rgb(51"],
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="#111"],
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="#000"],
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="#333"] {
                    color: var(--est-theme-text-secondary) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="rgb(17, 18, 17)"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="rgb(16, 16, 17)"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="rgb(22, 23, 23)"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="rgb(9, 9, 9)"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="17,18,17"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="color: rgb(17"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="rgb(0, 0, 0)"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="color: rgb(51"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="#111"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="#000"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button[style*="#333"] .ticket-sidebar__filter-name {
                    color: var(--est-theme-text-secondary) !important;
                }
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="rgb(17, 18, 17)"],
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="rgb(16, 16, 17)"],
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="rgb(22, 23, 23)"],
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="rgb(9, 9, 9)"],
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="rgb(0, 0, 0)"],
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="#111"],
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="#000"],
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="#333"] { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="rgb(17, 18, 17)"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="rgb(16, 16, 17)"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="rgb(22, 23, 23)"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="rgb(9, 9, 9)"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="rgb(0, 0, 0)"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="#111"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="#000"] .ticket-sidebar__filter-name,
                html[data-est-theme="dark"] .ticket-sidebar__filter-button[style*="#333"] .ticket-sidebar__filter-name { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-strip,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filters-block,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__user-block {
                    border-color: #3c4855 !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-strip { background-color: #3c4855 !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__load-more-button:hover,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__archive-button:hover {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-hover) !important;
                }

                /* The profile popover is rendered outside #ticket-app. */
                html[data-est-theme="dark"] .profile {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-raised) !important;
                    border: 1px solid var(--est-theme-border) !important;
                    box-shadow: 0 14px 36px rgba(0,0,0,.42) !important;
                }
                html[data-est-theme="dark"] .profile__item,
                html[data-est-theme="dark"] .profile__status {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: transparent !important;
                }
                html[data-est-theme="dark"] .profile__item:hover,
                html[data-est-theme="dark"] .profile__status:hover {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-hover) !important;
                }
                html[data-est-theme="dark"] .profile__statuses { background-color: var(--est-theme-raised) !important; }
                html[data-est-theme="dark"] .profile__status_current {
                    color: var(--est-theme-text) !important;
                    background-color: rgba(29,110,128,.25) !important;
                }
                html[data-est-theme="dark"] .profile__heading { color: var(--est-theme-text-muted) !important; }
                html[data-est-theme="dark"] .profile__separator {
                    border-color: var(--est-theme-border) !important;
                    background-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .profile__icon,
                html[data-est-theme="dark"] .profile__check { color: var(--est-theme-text-muted) !important; }
                html[data-est-theme="dark"] .profile__dot[style*="rgb(28, 28, 27)"],
                html[data-est-theme="dark"] .profile__dot[style*="rgb(0, 0, 0)"] {
                    box-shadow: 0 0 0 1px #b6c0cc !important;
                }

                /* Ticket details: two side panels need the same dark surface and readable field hierarchy. */
                html[data-est-theme="dark"] #ticket-app .ticket-left-block,
                html[data-est-theme="dark"] #ticket-app .ticket-right-block {
                    background-color: #17212c !important;
                    color: var(--est-theme-text-secondary) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-user,
                html[data-est-theme="dark"] #ticket-app .ticket-fields,
                html[data-est-theme="dark"] #ticket-app .ticket-modules {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-user__field-label,
                html[data-est-theme="dark"] #ticket-app .ticket-fields__field-name,
                html[data-est-theme="dark"] #ticket-app .ticket-fields__field-sla,
                html[data-est-theme="dark"] #ticket-app .ticket-user__fields-heading {
                    color: var(--est-theme-text-muted) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-user__field-value,
                html[data-est-theme="dark"] #ticket-app .ticket-user__field-name,
                html[data-est-theme="dark"] #ticket-app .ticket-user__field-value-text,
                html[data-est-theme="dark"] #ticket-app .ticket-fields__field,
                html[data-est-theme="dark"] #ticket-app .ticket-fields__field-input {
                    color: var(--est-theme-text) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-user__fields,
                html[data-est-theme="dark"] #ticket-app .ticket-user__basic-fields-group,
                html[data-est-theme="dark"] #ticket-app .ticket-user__custom-fields-group,
                html[data-est-theme="dark"] #ticket-app .ticket-fields__basic,
                html[data-est-theme="dark"] #ticket-app .ticket-fields__custom-fields {
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-user__fields-heading {
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-fields__field-sla .el-input__inner {
                    color: #ffc0c0 !important;
                    background-color: rgba(245,108,108,.14) !important;
                    border-color: rgba(245,108,108,.42) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-plugins__background,
                html[data-est-theme="dark"] #ticket-app .ticket-plugins__dialog,
                html[data-est-theme="dark"] #ticket-app .ticket-plugins__popper,
                html[data-est-theme="dark"] #ticket-app .ticket-plugins__iframe-dialog {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                }

                /* File cards, audit rows and the reply tabs are custom HelpDeskEddy UI. */
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-file,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-file-preview,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-file-actions {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-file-name { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-file-icon { color: var(--est-theme-link) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-file-btn-preview,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-file-btn-download { color: var(--est-theme-link) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-file-btn-preview:hover,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-file-btn-download:hover { color: #a4d9fb !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-audit__item {
                    color: var(--est-theme-text-secondary) !important;
                    border-color: #3c4855 !important;
                    background-color: transparent !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-audit__item:hover,
                html[data-est-theme="dark"] #ticket-app .ticket-audit__item:focus-within {
                    color: var(--est-theme-text) !important;
                    background-color: #283542 !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-audit__item-date,
                html[data-est-theme="dark"] #ticket-app .ticket-audit__item-user,
                html[data-est-theme="dark"] #ticket-app .ticket-audit__item-text { color: inherit !important; }
                html[data-est-theme="dark"] .ticket-audit__item {
                    color: var(--est-theme-text-secondary) !important;
                    border-color: #3c4855 !important;
                    background-color: transparent !important;
                }
                html[data-est-theme="dark"] .ticket-audit__item:hover,
                html[data-est-theme="dark"] .ticket-audit__item:focus-within {
                    color: var(--est-theme-text) !important;
                    background-color: #283542 !important;
                }
                html[data-est-theme="dark"] .ticket-audit__item-date,
                html[data-est-theme="dark"] .ticket-audit__item-user,
                html[data-est-theme="dark"] .ticket-audit__item-text { color: inherit !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-modules,
                html[data-est-theme="dark"] #ticket-app .ticket-modules .date_audit {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-surface) !important;
                    border-color: #3c4855 !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-modules .date_audit li {
                    color: var(--est-theme-text-muted) !important;
                    border-bottom: 1px solid #3c4855 !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-modules .date_audit li:last-child { border-bottom-color: #3c4855 !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-detail__editor .el-tabs__header,
                html[data-est-theme="dark"] #ticket-app .ticket-detail__editor .el-tabs__nav,
                html[data-est-theme="dark"] #ticket-app .ticket-detail__editor .el-tabs__item {
                    background-color: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-detail__editor .el-tabs__item { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-detail__editor .el-tabs__item.is-active {
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                    border-bottom-color: var(--est-theme-raised) !important;
                    color: var(--est-theme-text) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-editor__add-files-button,
                html[data-est-theme="dark"] #ticket-app .ticket-editor__emoji-box-btn {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border-strong) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-editor__add-files-button { color: var(--est-theme-link) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-editor__add-files-button .icon-attachment { color: inherit !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-editor__files .el-upload-dragger {
                    background: transparent !important;
                    border-color: var(--est-theme-border-strong) !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-editor__add-files-button:hover,
                html[data-est-theme="dark"] #ticket-app .ticket-editor__emoji-box-btn:hover {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-hover) !important;
                }
                html[data-est-theme="dark"] #ticket-app .plugin-custom-dropdown__dropbtn {
                    color: #d4e5e9 !important;
                    background: #2b4650 !important;
                    border: 1px solid #41616a !important;
                    border-radius: 5px !important;
                    box-shadow: none !important;
                    transition: background-color .15s ease, border-color .15s ease, color .15s ease;
                }
                html[data-est-theme="dark"] #ticket-app .plugin-custom-dropdown__dropbtn:hover,
                html[data-est-theme="dark"] #ticket-app .plugin-custom-dropdown__dropbtn:focus-visible {
                    color: #f0f7f8 !important;
                    background: #34545e !important;
                    border-color: #5b8792 !important;
                    outline: 0 !important;
                }
                html[data-est-theme="dark"] #ticket-app .plugin-custom-dropdown__list {
                    color: var(--est-theme-text-secondary) !important;
                    background: var(--est-theme-raised) !important;
                    border: 1px solid var(--est-theme-border-strong) !important;
                    border-radius: 5px !important;
                    box-shadow: 0 8px 20px rgba(0,0,0,.32) !important;
                }
                html[data-est-theme="dark"] #ticket-app .plugin-custom-dropdown__item {
                    color: var(--est-theme-text-secondary) !important;
                    background: transparent !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] #ticket-app .plugin-custom-dropdown__item a {
                    display: block;
                    color: var(--est-theme-text-secondary) !important;
                    background: transparent !important;
                    text-decoration: none !important;
                }
                html[data-est-theme="dark"] #ticket-app .plugin-custom-dropdown__item:hover,
                html[data-est-theme="dark"] #ticket-app .plugin-custom-dropdown__item:focus-within { background: var(--est-theme-hover) !important; }
                html[data-est-theme="dark"] #ticket-app .plugin-custom-dropdown__item:hover a,
                html[data-est-theme="dark"] #ticket-app .plugin-custom-dropdown__item:focus-within a { color: var(--est-theme-text) !important; }

                /* Dark navigation for account settings and tool-specific pages. */
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar,
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar__items {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-surface) !important;
                    border-color: #3c4855 !important;
                }
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar__item,
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar__item-icon,
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar__item-name {
                    color: var(--est-theme-text-secondary) !important;
                }
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar__item:hover,
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar__item_active {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-hover) !important;
                }
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar__item:hover .sidebar__item-icon,
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar__item:hover .sidebar__item-name,
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar__item_active .sidebar__item-icon,
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar__item_active .sidebar__item-name { color: var(--est-theme-text) !important; }
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar__main a {
                    color: var(--est-theme-text) !important;
                    border-color: var(--est-theme-accent) !important;
                    background-color: var(--est-theme-raised) !important;
                }
                html[data-est-theme="dark"] .container__sidebar-menu .sidebar__main a:hover { background-color: var(--est-theme-hover) !important; }

                /* Contacts and Element Plus buttons use their own components. */
                html[data-est-theme="dark"] .contacts__row,
                html[data-est-theme="dark"] .contacts__row_header {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .contacts__row .contacts__column { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] .contacts__row:not(.contacts__row_header) { background-color: var(--est-theme-surface) !important; }
                html[data-est-theme="dark"] .contacts__row:hover { background-color: #283542 !important; }
                html[data-est-theme="dark"] .el-plus-button {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border-strong) !important;
                }
                html[data-est-theme="dark"] .el-plus-button:hover,
                html[data-est-theme="dark"] .el-plus-button:focus-visible {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-hover) !important;
                    border-color: var(--est-theme-link) !important;
                }

                /* Notification drawer. */
                html[data-est-theme="dark"] .notifications {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-raised) !important;
                    border: 1px solid var(--est-theme-border) !important;
                    box-shadow: 0 16px 42px rgba(0,0,0,.42) !important;
                }
                html[data-est-theme="dark"] .notifications__head,
                html[data-est-theme="dark"] .notifications__tabs { background-color: var(--est-theme-surface) !important; }
                html[data-est-theme="dark"] .notifications__title { color: var(--est-theme-text) !important; }
                html[data-est-theme="dark"] .notifications__tab {
                    color: var(--est-theme-text-secondary) !important;
                    border-color: transparent !important;
                    background: transparent !important;
                }
                html[data-est-theme="dark"] .notifications__tab:hover { color: var(--est-theme-text) !important; background-color: var(--est-theme-hover) !important; }
                html[data-est-theme="dark"] .notifications__tab_active {
                    color: var(--est-theme-text) !important;
                    border-bottom-color: var(--est-theme-link) !important;
                }
                html[data-est-theme="dark"] .notifications__tab-count,
                html[data-est-theme="dark"] .notifications__avatar { color: var(--est-theme-text-secondary) !important; background-color: #2a3745 !important; }
                html[data-est-theme="dark"] .notifications__separator,
                html[data-est-theme="dark"] .notifications__item { border-color: #3c4855 !important; }
                html[data-est-theme="dark"] .notifications__body,
                html[data-est-theme="dark"] .notifications__list { background-color: var(--est-theme-raised) !important; }
                html[data-est-theme="dark"] .notifications__item:hover,
                html[data-est-theme="dark"] .notifications__item_unread { background-color: rgba(117,196,244,.06) !important; }
                html[data-est-theme="dark"] .notifications__link,
                html[data-est-theme="dark"] .notifications__item-text,
                html[data-est-theme="dark"] .notifications__item-detail { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] .notifications__item-title,
                html[data-est-theme="dark"] .notifications__item-number { color: var(--est-theme-link) !important; }
                html[data-est-theme="dark"] .notifications__item-time { color: var(--est-theme-text-muted) !important; }
                html[data-est-theme="dark"] .notifications__day {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-surface) !important;
                    border: 1px solid var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .notifications__icon-button,
                html[data-est-theme="dark"] .notifications__ghost {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: transparent !important;
                    border-color: transparent !important;
                }
                html[data-est-theme="dark"] .notifications__icon-button:hover,
                html[data-est-theme="dark"] .notifications__ghost:hover { color: var(--est-theme-text) !important; background-color: var(--est-theme-hover) !important; }

                /* Analytics uses a separately-prefixed Element Plus build. */
                html[data-est-theme="dark"] .el-db-select__wrapper,
                html[data-est-theme="dark"] .el-db-input__wrapper,
                html[data-est-theme="dark"] .el-db-input,
                html[data-est-theme="dark"] .el-db-select__selected-item,
                html[data-est-theme="dark"] .el-db-select__placeholder,
                html[data-est-theme="dark"] .el-db-select__selection,
                html[data-est-theme="dark"] .el-db-select__input {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border-strong) !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] .el-db-select__wrapper:hover,
                html[data-est-theme="dark"] .el-db-select__wrapper.is-focused { border-color: var(--est-theme-link) !important; }
                html[data-est-theme="dark"] .el-db-select-dropdown,
                html[data-est-theme="dark"] .el-db-select-dropdown__wrap,
                html[data-est-theme="dark"] .el-db-select__popper,
                html[data-est-theme="dark"] .el-db-popper,
                html[data-est-theme="dark"] .el-db-tooltip__popper {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                    box-shadow: 0 12px 32px rgba(0,0,0,.38) !important;
                }
                html[data-est-theme="dark"] .el-db-select-dropdown__item { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] .el-db-select-dropdown__item:hover,
                html[data-est-theme="dark"] .el-db-select-dropdown__item.is-hovering { background-color: var(--est-theme-hover) !important; }
                html[data-est-theme="dark"] .el-db-select-dropdown__item.is-selected { color: var(--est-theme-link) !important; background-color: rgba(117,196,244,.1) !important; }
                html[data-est-theme="dark"] .el-db-button:not(.is-link):not(.is-text) {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border-strong) !important;
                }
                html[data-est-theme="dark"] .el-db-button--primary { color: #fff !important; background-color: var(--est-theme-accent) !important; border-color: var(--est-theme-accent) !important; }
                html[data-est-theme="dark"] .el-db-button.is-link,
                html[data-est-theme="dark"] .el-db-button.is-text { color: var(--est-theme-link) !important; background: transparent !important; }

                html[data-est-theme="dark"] .inn-manager__go {
                    color: #fff !important;
                    background-color: var(--est-theme-accent) !important;
                    border: 1px solid var(--est-theme-accent) !important;
                }
                html[data-est-theme="dark"] .inn-manager__go:hover { background-color: #285d6c !important; }
                html[data-est-theme="dark"] .inn-manager__input { color: var(--est-theme-text) !important; background-color: #151d27 !important; border-color: var(--est-theme-border-strong) !important; }
                html[data-est-theme="dark"] .inn-manager__empty,
                html[data-est-theme="dark"] .inn-manager__result { color: var(--est-theme-text-secondary) !important; }

                html[data-est-theme="dark"] #ticket-app .ticket-sidebar { border-right-color: var(--est-theme-border) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__heading,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button:hover,
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-button.active {
                    background-color: var(--est-theme-raised) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-strip,
                html[data-est-theme="dark"] #ticket-app .ticket-list__heading,
                html[data-est-theme="dark"] #ticket-app .ticket-detail__title { border-color: var(--est-theme-border) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-list__filter-count {
                    display: inline-flex !important;
                    align-items: center !important;
                    justify-content: center !important;
                    min-width: 22px !important;
                    min-height: 22px !important;
                    padding: 0 6px !important;
                    color: #f3f7fb !important;
                    background: var(--est-theme-selected) !important;
                    border: 1px solid var(--est-theme-border-strong) !important;
                    border-radius: 999px !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-list__filter-count > span {
                    color: inherit !important;
                    background: transparent !important;
                    line-height: 1 !important;
                }
                html[data-est-theme="dark"] #ticket-app #tab-post,
                html[data-est-theme="dark"] #ticket-app #tab-comment {
                    color: var(--est-theme-text-secondary) !important;
                    background: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] #ticket-app #tab-post.is-active,
                html[data-est-theme="dark"] #ticket-app #tab-comment.is-active {
                    color: var(--est-theme-text) !important;
                    background: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                    border-bottom-color: var(--est-theme-raised) !important;
                }
                html[data-est-theme="dark"] #ticket-app #pane-post,
                html[data-est-theme="dark"] #ticket-app #pane-comment { border-color: var(--est-theme-border) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-sidebar__filter-strip,
                html[data-est-theme="dark"] #ticket-app .ticket-user__fields,
                html[data-est-theme="dark"] #ticket-app .ticket-user__basic-fields-group,
                html[data-est-theme="dark"] #ticket-app .ticket-user__custom-fields-group,
                html[data-est-theme="dark"] #ticket-app .ticket-fields__basic,
                html[data-est-theme="dark"] #ticket-app .ticket-fields__custom-fields,
                html[data-est-theme="dark"] #ticket-app .ticket-detail__title,
                html[data-est-theme="dark"] #ticket-app .ticket-detail__editor,
                html[data-est-theme="dark"] #ticket-app .ticket-editor__with-borders { border-color: #3c4855 !important; }

                html[data-est-theme="dark"] #ticket-app .ticket-tabs__tab,
                html[data-est-theme="dark"] #ticket-app .ticket-tabs__tab_more,
                html[data-est-theme="dark"] #ticket-app .ticket-tabs__close-all {
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                    color: var(--est-theme-text-secondary) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-tabs__tab:hover,
                html[data-est-theme="dark"] #ticket-app .ticket-tabs__more-tab:hover,
                html[data-est-theme="dark"] #ticket-app .ticket-tabs__tab_more:hover,
                html[data-est-theme="dark"] #ticket-app .ticket-tabs__close-all:hover {
                    background-color: var(--est-theme-hover) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-tabs__tab_active,
                html[data-est-theme="dark"] #ticket-app .ticket-tabs__more-tab_active {
                    background-color: var(--est-theme-accent) !important;
                    border-color: var(--est-theme-accent) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-tabs__tab-divider { background-color: var(--est-theme-border-strong) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-tabs__tab-badge { border-color: var(--est-theme-surface) !important; }

                html[data-est-theme="dark"] .el-table,
                html[data-est-theme="dark"] .el-table__expanded-cell,
                html[data-est-theme="dark"] .el-table__fixed,
                html[data-est-theme="dark"] .el-table__fixed-right,
                html[data-est-theme="dark"] .el-table__fixed-right-patch {
                    background-color: var(--est-theme-surface) !important;
                    color: var(--est-theme-text) !important;
                }
                html[data-est-theme="dark"] .el-table th.el-table__cell,
                html[data-est-theme="dark"] .el-table__header-wrapper tbody td.el-table__cell,
                html[data-est-theme="dark"] .el-table__header-wrapper .el-table__cell {
                    background-color: var(--est-theme-raised) !important;
                    color: var(--est-theme-text-secondary) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content table,
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content .table,
                html[data-est-theme="dark"][data-est-filter-page="true"] table,
                html[data-est-theme="dark"][data-est-filter-page="true"] .table,
                html[data-est-theme="dark"][data-est-filter-page="true"] [class*="filter-list"]:not([class*="button"]):not([class*="action"]):not([class*="switch"]):not([class*="icon"]),
                html[data-est-theme="dark"][data-est-filter-page="true"] [class*="filter-table"]:not([class*="button"]):not([class*="action"]):not([class*="switch"]):not([class*="icon"]),
                html[data-est-theme="dark"][data-est-filter-page="true"] [class*="filters-list"]:not([class*="button"]):not([class*="action"]):not([class*="switch"]):not([class*="icon"]),
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content [class*="filter-list"]:not([class*="button"]):not([class*="action"]):not([class*="switch"]):not([class*="icon"]),
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content [class*="filter-table"]:not([class*="button"]):not([class*="action"]):not([class*="switch"]):not([class*="icon"]),
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content [class*="filters-list"]:not([class*="button"]):not([class*="action"]):not([class*="switch"]):not([class*="icon"]) {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content table th,
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content .table th,
                html[data-est-theme="dark"][data-est-filter-page="true"] table th,
                html[data-est-theme="dark"][data-est-filter-page="true"] .table th,
                html[data-est-theme="dark"][data-est-filter-page="true"] [class*="filter-list"] [class*="header"],
                html[data-est-theme="dark"][data-est-filter-page="true"] [class*="filter-table"] [class*="header"],
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content [class*="filter-list"] [class*="header"],
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content [class*="filter-table"] [class*="header"] {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content table td,
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content .table td,
                html[data-est-theme="dark"][data-est-filter-page="true"] table td,
                html[data-est-theme="dark"][data-est-filter-page="true"] .table td,
                html[data-est-theme="dark"][data-est-filter-page="true"] [class*="filter-list"] [class*="row"],
                html[data-est-theme="dark"][data-est-filter-page="true"] [class*="filter-table"] [class*="row"],
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content [class*="filter-list"] [class*="row"],
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content [class*="filter-table"] [class*="row"] {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content table tbody tr:hover td,
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content .table tbody tr:hover td,
                html[data-est-theme="dark"][data-est-filter-page="true"] table tbody tr:hover td,
                html[data-est-theme="dark"][data-est-filter-page="true"] .table tbody tr:hover td,
                html[data-est-theme="dark"][data-est-filter-page="true"] [class*="filter-list"] [class*="row"]:hover,
                html[data-est-theme="dark"][data-est-filter-page="true"] [class*="filter-table"] [class*="row"]:hover,
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content [class*="filter-list"] [class*="row"]:hover,
                html[data-est-theme="dark"][data-est-filter-page="true"] .container__content [class*="filter-table"] [class*="row"]:hover {
                    background-color: var(--est-theme-hover) !important;
                }
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter,
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter-form {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-page) !important;
                }
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter__heading,
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter-form__block,
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter-form__delete-block,
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter-form__logical-block {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter-form__heading {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter-form__or-statement,
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter-form__hint {
                    color: var(--est-theme-text-muted) !important;
                }
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter-form__add-button,
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter-form__delete-button {
                    color: var(--est-theme-link) !important;
                    background: transparent !important;
                    border-color: transparent !important;
                }
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter-form__add-button:hover,
                html[data-est-theme="dark"][data-est-filter-page="true"] .ticket-filter-form__delete-button:hover {
                    color: #a4d9fb !important;
                    background: var(--est-theme-hover) !important;
                }
                html[data-est-theme="dark"] .el-table td.el-table__cell {
                    background-color: transparent !important;
                    color: var(--est-theme-text) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .el-table::before,
                html[data-est-theme="dark"] .el-table::after,
                html[data-est-theme="dark"] .el-table__fixed::before,
                html[data-est-theme="dark"] .el-table__fixed-right::before {
                    background-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .el-table__body tr { background-color: var(--est-theme-surface) !important; }
                html[data-est-theme="dark"] .el-table__body tr.el-table__row--striped { background-color: #1c2631 !important; }
                html[data-est-theme="dark"] .el-table__body tr.hover-row > td.el-table__cell { background-color: var(--est-theme-hover) !important; }
                html[data-est-theme="dark"] .el-table__body tr.current-row > td.el-table__cell,
                html[data-est-theme="dark"] .el-table__body tr.selection-row > td.el-table__cell { background-color: var(--est-theme-selected) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-list .ticket-list__column-sla-reached { background-color: rgba(245,108,108,.14) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-list .ticket-list__column-freeze { background-color: rgba(64,158,255,.14) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-list .ticket-list-column-title__post-count,
                html[data-est-theme="dark"] #ticket-app .ticket-list .common-value,
                html[data-est-theme="dark"] #ticket-app .ticket-list .ticket-list_ticket-type-icon,
                html[data-est-theme="dark"] #ticket-app .ticket-list .ticket-list-column-title__container .ticket-list-column-title__icon,
                html[data-est-theme="dark"] #ticket-app .ticket-list .ticket-list-column-title__info-button button,
                html[data-est-theme="dark"] #ticket-app .ticket-list .ticket-list-column-title__new-window button { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-list button.text-button.user-color {
                    color: var(--est-theme-link) !important;
                    background: transparent !important;
                    border-color: transparent !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-list button.text-button.user-color:hover {
                    color: #a4d9fb !important;
                }
                html[data-est-theme="dark"] .el-table__empty-text { color: var(--est-theme-text-muted) !important; }

                html[data-est-theme="dark"] .el-card,
                html[data-est-theme="dark"] .el-collapse,
                html[data-est-theme="dark"] .el-collapse-item__header,
                html[data-est-theme="dark"] .el-collapse-item__wrap,
                html[data-est-theme="dark"] .el-tabs__nav-wrap::after,
                html[data-est-theme="dark"] .el-transfer-panel,
                html[data-est-theme="dark"] .el-tree,
                html[data-est-theme="dark"] .el-tree-node__content:hover,
                html[data-est-theme="dark"] .el-pagination button,
                html[data-est-theme="dark"] .el-pagination .el-pager li {
                    background-color: var(--est-theme-surface) !important;
                    color: var(--est-theme-text-secondary) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .el-card__header,
                html[data-est-theme="dark"] .el-collapse-item__header,
                html[data-est-theme="dark"] .el-transfer-panel__header,
                html[data-est-theme="dark"] .el-tabs__nav-wrap::after { border-color: var(--est-theme-border) !important; }
                html[data-est-theme="dark"] .el-tabs__item { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] .el-tabs__item.is-active,
                html[data-est-theme="dark"] .el-tabs__item:hover { color: var(--est-theme-link) !important; }
                html[data-est-theme="dark"] .el-tabs__item.is-active {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .el-tabs--card > .el-tabs__header .el-tabs__item {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .el-tabs--card > .el-tabs__header .el-tabs__item.is-active {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-bottom-color: var(--est-theme-raised) !important;
                }
                html[data-est-theme="dark"] .dashboard-tabs {
                    background: var(--est-theme-surface) !important;
                    border-bottom: 1px solid var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .dashboard-tabs__tab {
                    color: var(--est-theme-text-secondary) !important;
                    background: transparent !important;
                    border: 0 !important;
                    border-bottom: 2px solid transparent !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] .dashboard-tabs__tab:hover {
                    color: var(--est-theme-text) !important;
                    background: var(--est-theme-hover) !important;
                }
                html[data-est-theme="dark"] .dashboard-tabs__tab--active {
                    color: var(--est-theme-text) !important;
                    background: var(--est-theme-raised) !important;
                    border-bottom-color: var(--est-theme-link) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-tabs__tab_active,
                html[data-est-theme="dark"] #ticket-app .ticket-tabs__more-tab_active {
                    color: #ffffff !important;
                }
                html[data-est-theme="dark"] .el-pagination button:disabled,
                html[data-est-theme="dark"] .el-pagination .el-pager li.is-disabled { color: #697787 !important; }
                html[data-est-theme="dark"] .el-tag {
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border-strong) !important;
                    color: var(--est-theme-text-secondary) !important;
                }
                html[data-est-theme="dark"] .el-tag--success { background-color: rgba(103,194,58,.14) !important; border-color: rgba(103,194,58,.35) !important; color: #9cde81 !important; }
                html[data-est-theme="dark"] .el-tag--warning { background-color: rgba(230,162,60,.14) !important; border-color: rgba(230,162,60,.35) !important; color: #f0bf72 !important; }
                html[data-est-theme="dark"] .el-tag--danger,
                html[data-est-theme="dark"] .el-tag--error { background-color: rgba(245,108,108,.14) !important; border-color: rgba(245,108,108,.35) !important; color: #ff9a9a !important; }
                html[data-est-theme="dark"] .el-tag .el-tag__close {
                    color: #d3dce5 !important;
                    background-color: #435160 !important;
                    border-radius: 50%;
                }
                html[data-est-theme="dark"] .el-tag .el-tag__close:hover {
                    color: #f6f8fa !important;
                    background-color: #65778a !important;
                }
                html[data-est-theme="dark"] .el-alert {
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .el-alert__title,
                html[data-est-theme="dark"] .el-alert__description { color: var(--est-theme-text-secondary) !important; }

                html[data-est-theme="dark"] a:not(.ticket-sidebar__filter-button):not(.menu__item):not(.sidebar__item),
                html[data-est-theme="dark"] .el-link { color: var(--est-theme-link) !important; }
                html[data-est-theme="dark"] .el-link:hover,
                html[data-est-theme="dark"] a:not(.ticket-sidebar__filter-button):not(.menu__item):not(.sidebar__item):hover { color: #a4d9fb !important; }
                html[data-est-theme="dark"] .profile a.profile__item,
                html[data-est-theme="dark"] .profile a.profile__item .profile__name { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] .profile a.profile__item:hover,
                html[data-est-theme="dark"] .profile a.profile__item:hover .profile__name { color: var(--est-theme-text) !important; }
                html[data-est-theme="dark"] .menu a.menu__item,
                html[data-est-theme="dark"] .menu a.menu__item .menu__item-icon,
                html[data-est-theme="dark"] .menu a.menu__item .menu__item-name { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] .menu a.menu__item .menu__item-icon,
                html[data-est-theme="dark"] .menu a.menu__item .menu__item-icon i,
                html[data-est-theme="dark"] .menu a.menu__item .menu__item-icon::before,
                html[data-est-theme="dark"] .menu a.menu__item .menu__item-icon i::before,
                html[data-est-theme="dark"] .menu a.menu__item .menu__item-icon [class^="hde-"],
                html[data-est-theme="dark"] .menu a.menu__item .menu__item-icon [class^="hde-"]::before {
                    background-color: transparent !important;
                    background: transparent !important;
                    background-image: none !important;
                    border-color: transparent !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] .menu a.menu__item:hover,
                html[data-est-theme="dark"] .menu a.menu__item.is-active,
                html[data-est-theme="dark"] .menu a.menu__item:hover .menu__item-icon,
                html[data-est-theme="dark"] .menu a.menu__item:hover .menu__item-name,
                html[data-est-theme="dark"] .menu a.menu__item.is-active .menu__item-icon,
                html[data-est-theme="dark"] .menu a.menu__item.is-active .menu__item-name { color: #f3f7fb !important; }
                html[data-est-theme="dark"] .menu a.menu__item.is-active .menu__item-icon,
                html[data-est-theme="dark"] .menu a.menu__item.is-active .menu__item-icon i,
                html[data-est-theme="dark"] .menu a.menu__item.is-active .menu__item-icon::before,
                html[data-est-theme="dark"] .menu a.menu__item.is-active .menu__item-icon i::before,
                html[data-est-theme="dark"] .menu a.menu__item.is-active .menu__item-icon [class^="hde-"],
                html[data-est-theme="dark"] .menu a.menu__item.is-active .menu__item-icon [class^="hde-"]::before {
                    color: #f3f7fb !important;
                    background-color: transparent !important;
                    background: transparent !important;
                    background-image: none !important;
                    border-color: transparent !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] .el-button--primary,
                html[data-est-theme="dark"] .el-button--primary:hover,
                html[data-est-theme="dark"] .el-button--primary:focus {
                    color: #fff !important;
                    background-color: var(--est-theme-accent) !important;
                    border-color: var(--est-theme-accent) !important;
                }
                html[data-est-theme="dark"] .el-button--info {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border-strong) !important;
                }
                html[data-est-theme="dark"] .el-button--info:hover { color: var(--est-theme-text) !important; background-color: var(--est-theme-hover) !important; }
                html[data-est-theme="dark"] .el-button--success {
                    color: #b7e7a3 !important;
                    background-color: rgba(103,194,58,.14) !important;
                    border-color: rgba(103,194,58,.46) !important;
                }
                html[data-est-theme="dark"] .el-button--warning {
                    color: #f2c578 !important;
                    background-color: rgba(230,162,60,.14) !important;
                    border-color: rgba(230,162,60,.46) !important;
                }
                html[data-est-theme="dark"] .el-button--danger {
                    color: #ffadad !important;
                    background-color: rgba(245,108,108,.14) !important;
                    border-color: rgba(245,108,108,.46) !important;
                }
                html[data-est-theme="dark"] .el-button--success:hover { background-color: rgba(103,194,58,.22) !important; }
                html[data-est-theme="dark"] .el-button--warning:hover { background-color: rgba(230,162,60,.22) !important; }
                html[data-est-theme="dark"] .el-button--danger:hover { background-color: rgba(245,108,108,.22) !important; }
                html[data-est-theme="dark"] .el-button:focus-visible,
                html[data-est-theme="dark"] .menu a.menu__item:focus-visible,
                html[data-est-theme="dark"] .profile a.profile__item:focus-visible,
                html[data-est-theme="dark"] .profile .profile__status:focus-visible {
                    outline: 2px solid var(--est-theme-link) !important;
                    outline-offset: 2px !important;
                }
                html[data-est-theme="dark"] .el-button:not(.el-button--primary):not(.el-button--success):not(.el-button--warning):not(.el-button--danger):not(.el-button--info):not(.el-button--text),
                html[data-est-theme="dark"] .el-button.is-plain:not(.el-button--text) {
                    color: var(--est-theme-text-secondary) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border-strong) !important;
                }
                html[data-est-theme="dark"] .el-button:not(.el-button--primary):not(.el-button--success):not(.el-button--warning):not(.el-button--danger):not(.el-button--info):not(.el-button--text):hover {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-hover) !important;
                    border-color: var(--est-theme-link) !important;
                }
                html[data-est-theme="dark"] .el-button--text {
                    color: var(--est-theme-link) !important;
                    background: transparent !important;
                    border-color: transparent !important;
                }
                html[data-est-theme="dark"] .el-button--text:hover,
                html[data-est-theme="dark"] .el-button--text:focus { color: #a4d9fb !important; background: var(--est-theme-hover) !important; }

                html[data-est-theme="dark"] .el-input__inner,
                html[data-est-theme="dark"] .el-textarea__inner,
                html[data-est-theme="dark"] .el-select .el-input.is-focus .el-input__inner,
                html[data-est-theme="dark"] .el-cascader .el-input__inner,
                html[data-est-theme="dark"] .el-date-editor .el-input__inner {
                    color: var(--est-theme-text) !important;
                    background-color: #151d27 !important;
                    border-color: var(--est-theme-border-strong) !important;
                    caret-color: var(--est-theme-text) !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] .el-input__inner::placeholder,
                html[data-est-theme="dark"] .el-textarea__inner::placeholder { color: var(--est-theme-text-muted) !important; }
                html[data-est-theme="dark"] .el-input__inner:focus,
                html[data-est-theme="dark"] .el-textarea__inner:focus,
                html[data-est-theme="dark"] .el-input.is-focus .el-input__inner {
                    border-color: var(--est-theme-link) !important;
                    box-shadow: 0 0 0 2px rgba(117,196,244,.2) !important;
                }
                html[data-est-theme="dark"] .el-input.is-disabled .el-input__inner,
                html[data-est-theme="dark"] .el-textarea.is-disabled .el-textarea__inner { background-color: #1b2530 !important; color: #7d8a99 !important; }
                html[data-est-theme="dark"] .el-checkbox__inner,
                html[data-est-theme="dark"] .el-radio__inner { background-color: #151d27 !important; border-color: var(--est-theme-border-strong) !important; }
                html[data-est-theme="dark"] .el-loading-mask {
                    background-color: rgba(7,11,16,.58) !important;
                    backdrop-filter: blur(1px);
                }
                html[data-est-theme="dark"] .el-loading-spinner .circular,
                html[data-est-theme="dark"] .el-loading-spinner .path { stroke: var(--est-theme-link) !important; }
                html[data-est-theme="dark"] .el-loading-spinner .el-loading-text { color: var(--est-theme-text-secondary) !important; }

                html[data-est-theme="dark"] .el-dialog,
                html[data-est-theme="dark"] .el-message-box,
                html[data-est-theme="dark"] .el-popover,
                html[data-est-theme="dark"] .el-select-dropdown,
                html[data-est-theme="dark"] .el-cascader__dropdown,
                html[data-est-theme="dark"] .el-dropdown-menu,
                html[data-est-theme="dark"] .el-picker-panel,
                html[data-est-theme="dark"] .el-date-picker,
                html[data-est-theme="dark"] .el-drawer,
                html[data-est-theme="dark"] .el-notification,
                html[data-est-theme="dark"] .el-autocomplete-suggestion,
                html[data-est-theme="dark"] .el-color-dropdown {
                    color: var(--est-theme-text) !important;
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .el-dialog__header,
                html[data-est-theme="dark"] .el-dialog__body,
                html[data-est-theme="dark"] .el-dialog__footer,
                html[data-est-theme="dark"] .el-message-box__header,
                html[data-est-theme="dark"] .el-message-box__content,
                html[data-est-theme="dark"] .el-message-box__btns { color: var(--est-theme-text) !important; }
                html[data-est-theme="dark"] .el-dialog__title,
                html[data-est-theme="dark"] .el-popover__title,
                html[data-est-theme="dark"] .el-form-item__label { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] .el-select-dropdown__item,
                html[data-est-theme="dark"] .el-cascader-node,
                html[data-est-theme="dark"] .el-dropdown-menu__item,
                html[data-est-theme="dark"] .el-picker-panel__content { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] .el-select-dropdown__item.hover,
                html[data-est-theme="dark"] .el-select-dropdown__item:hover,
                html[data-est-theme="dark"] .el-cascader-node:not(.is-disabled):hover,
                html[data-est-theme="dark"] .el-dropdown-menu__item:not(.is-disabled):hover { background-color: var(--est-theme-hover) !important; }
                html[data-est-theme="dark"] .el-table-filter,
                html[data-est-theme="dark"] .el-table-filter__list-item { background-color: var(--est-theme-raised) !important; color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] .el-table-filter__list-item:hover { background-color: var(--est-theme-hover) !important; }

                html[data-est-theme="dark"] #ticket-app .ticket-detail__history-ticket,
                html[data-est-theme="dark"] #ticket-app .ticket-detail__history-conversation { background-color: var(--est-theme-raised) !important; color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-detail__history-ticket_current { background-color: #2a3745 !important; color: var(--est-theme-text) !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-text_user {
                    background-color: #293543 !important;
                    border: 1px solid #3a4857;
                    color: var(--est-theme-text) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-text_staff {
                    background-color: #303d4b !important;
                    border: 1px solid #41505f;
                    color: var(--est-theme-text) !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-text_comment,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-text_comment-own,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-text_system {
                    background-color: #356b7d !important;
                    border: 1px solid #6aa0b0 !important;
                    color: #f7fbfd !important;
                    opacity: 1 !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message_comment,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-meta_comment,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-text_comment-own {
                    color: #f7fbfd !important;
                    opacity: 1 !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-text_comment a,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-text_comment a strong {
                    color: #a6e0ff !important;
                    text-decoration: underline !important;
                    text-decoration-color: rgba(166,224,255,.62) !important;
                    text-underline-offset: 2px;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-text_comment a:hover,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-text_comment a:hover strong { color: #d0efff !important; }
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-html pre {
                    background-color: #151d27 !important;
                    border-color: var(--est-theme-border-strong) !important;
                    color: #dce5ee !important;
                }
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-reactions-span,
                html[data-est-theme="dark"] #ticket-app .ticket-conversation__message-sent-button {
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border-strong) !important;
                    color: var(--est-theme-text-secondary) !important;
                }

                html[data-est-theme="dark"] .plugin-pin-messages,
                html[data-est-theme="dark"] .plugin-pin-messages__container {
                    color: var(--est-theme-text) !important;
                    background: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .plugin-pin-messages__heading {
                    color: var(--est-theme-text) !important;
                    background: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .plugin-pin-messages__heading-title {
                    color: var(--est-theme-text-secondary) !important;
                }
                html[data-est-theme="dark"] .plugin-pin-messages__heading-actions,
                html[data-est-theme="dark"] .plugin-pin-messages__list {
                    background: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .plugin-pin-messages__btn {
                    color: var(--est-theme-text-secondary) !important;
                    background: var(--est-theme-raised) !important;
                    border: 1px solid var(--est-theme-border-strong) !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] .plugin-pin-messages__btn:not(:disabled):hover {
                    color: var(--est-theme-text) !important;
                    background: var(--est-theme-hover) !important;
                    border-color: var(--est-theme-link) !important;
                }
                html[data-est-theme="dark"] .plugin-pin-messages__btn:disabled {
                    color: var(--est-theme-text-muted) !important;
                    background: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                    opacity: .7 !important;
                }
                html[data-est-theme="dark"] .plugin-pin-messages__message {
                    color: var(--est-theme-text) !important;
                    background: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .plugin-pin-messages__message-meta,
                html[data-est-theme="dark"] .plugin-pin-messages__message-meta a {
                    color: var(--est-theme-link) !important;
                }
                html[data-est-theme="dark"] .plugin-pin-messages__message-text {
                    color: var(--est-theme-text) !important;
                    background: #263d49 !important;
                    border-color: #3c5664 !important;
                }
                html[data-est-theme="dark"] .plugin-pin-messages__message-preview {
                    color: var(--est-theme-text) !important;
                }

                html[data-est-theme="dark"] .ck,
                html[data-est-theme="dark"] .ck.ck-editor,
                html[data-est-theme="dark"] .ck.ck-toolbar,
                html[data-est-theme="dark"] .ck.ck-toolbar .ck-toolbar__items,
                html[data-est-theme="dark"] .ck.ck-dropdown__panel,
                html[data-est-theme="dark"] .ck.ck-list,
                html[data-est-theme="dark"] .ck.ck-input,
                html[data-est-theme="dark"] .ck.ck-labeled-field-view__input-wrapper {
                    --ck-color-base-foreground: #202b38;
                    --ck-color-base-background: #19222d;
                    --ck-color-base-border: #344252;
                    --ck-color-base-text: #e7edf4;
                    --ck-color-base-active: #23869b;
                    --ck-color-base-active-focus: #35a0b7;
                    --ck-color-focus-border: #55b4cb;
                    --ck-color-focus-outer-shadow: rgba(53,160,183,.22);
                    --ck-color-button-default-hover-background: #293747;
                    --ck-color-button-default-active-background: #303e4d;
                    --ck-color-button-on-background: #223b45;
                    --ck-color-button-on-hover-background: #284b57;
                    --ck-color-list-background: #202b38;
                    --ck-color-list-button-hover-background: #293747;
                    --ck-color-panel-background: #202b38;
                    --ck-color-panel-border: #344252;
                    --ck-color-toolbar-background: #19222d;
                    --ck-color-toolbar-border: #344252;
                    --ck-color-input-background: #151d27;
                    --ck-color-input-border: #465667;
                    --ck-color-input-text: #e7edf4;
                    --ck-color-engine-placeholder-text: #8f9cab;
                    --ck-color-link-default: #75c4f4;
                    --ck-color-tooltip-background: #e7edf4;
                    --ck-color-tooltip-text: #121820;
                }
                html[data-est-theme="dark"] .ck.ck-editor,
                html[data-est-theme="dark"] .ck.ck-editor__top,
                html[data-est-theme="dark"] .ck.ck-sticky-panel__content,
                html[data-est-theme="dark"] .ck.ck-toolbar,
                html[data-est-theme="dark"] .ck.ck-toolbar__items,
                html[data-est-theme="dark"] .ck.ck-editor__main,
                html[data-est-theme="dark"] .ck.ck-editor__editable_inline {
                    border-color: #344252 !important;
                    box-shadow: none !important;
                }
                html[data-est-theme="dark"] .ck.ck-editor__top,
                html[data-est-theme="dark"] .ck.ck-sticky-panel__content,
                html[data-est-theme="dark"] .ck.ck-toolbar,
                html[data-est-theme="dark"] .ck.ck-toolbar__items { background: #19222d !important; }
                html[data-est-theme="dark"] .ck.ck-editor__main,
                html[data-est-theme="dark"] .ck.ck-editor__editable_inline { background: #151d27 !important; color: #e7edf4 !important; }
                html[data-est-theme="dark"] .ck.ck-editor__editable_inline.ck-focused { border-color: #55b4cb !important; }
                html[data-est-theme="dark"] .ck.ck-button:not(.ck-disabled):hover,
                html[data-est-theme="dark"] .ck.ck-list__item .ck-button:hover { background-color: #293747 !important; }

                html[data-est-theme="dark"] .emoji-hotbar {
                    background: var(--est-theme-surface) !important;
                    border-color: var(--est-theme-border) !important;
                    box-shadow: 0 2px 8px rgba(0,0,0,.2) !important;
                }
                html[data-est-theme="dark"] .ticket-editor__ckeditor .ck-editor__main::before { background: var(--est-theme-border) !important; }
                html[data-est-theme="dark"] .emoji-btn {
                    background: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border-strong) !important;
                    color: var(--est-theme-text) !important;
                }
                html[data-est-theme="dark"] .emoji-btn:hover { background: var(--est-theme-hover) !important; }

                html[data-est-theme="dark"] .est-settings-page {
                    background: var(--est-theme-page) !important;
                    color: var(--est-theme-text) !important;
                    border-left-color: var(--est-theme-border) !important;
                }
                html[data-est-theme="dark"] .est-settings-modules,
                html[data-est-theme="dark"] .est-settings-back,
                html[data-est-theme="dark"] .est-settings-button,
                html[data-est-theme="dark"] .est-settings-reset,
                html[data-est-theme="dark"] .est-ticket-color-plus {
                    background: var(--est-theme-surface) !important;
                    color: var(--est-theme-text-secondary) !important;
                    border-color: var(--est-theme-border-strong) !important;
                }
                html[data-est-theme="dark"] .est-settings-module,
                html[data-est-theme="dark"] .est-settings-module-options,
                html[data-est-theme="dark"] .est-settings-header h1 { color: var(--est-theme-text) !important; }
                html[data-est-theme="dark"] .est-settings-disclosure { color: var(--est-theme-text-muted) !important; }
                html[data-est-theme="dark"] .est-settings-disclosure:hover:not(:disabled) { background: var(--est-theme-hover) !important; color: var(--est-theme-link) !important; border-color: var(--est-theme-border-strong) !important; }
                html[data-est-theme="dark"] .est-settings-module-block { border-top-color: var(--est-theme-border) !important; }
                html[data-est-theme="dark"] .est-settings-hint,
                html[data-est-theme="dark"] .est-settings-footer,
                html[data-est-theme="dark"] .est-settings-sound-status,
                html[data-est-theme="dark"] .est-settings-background-status,
                html[data-est-theme="dark"] .est-settings-background-note { color: var(--est-theme-text-muted) !important; }
                html[data-est-theme="dark"] .est-settings-background-title { color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] .est-settings-background-area { border-bottom-color: var(--est-theme-border) !important; }
                html[data-est-theme="dark"] .est-settings-button:hover,
                html[data-est-theme="dark"] .est-settings-reset:hover,
                html[data-est-theme="dark"] .est-ticket-color-plus:hover { color: var(--est-theme-link) !important; border-color: var(--est-theme-link) !important; }
                html[data-est-theme="dark"] .est-settings-toggle::after { background: #f1f5f9 !important; }
                html[data-est-theme="dark"] .est-ticket-color-trigger,
                html[data-est-theme="dark"] .est-ticket-color-tab-trigger,
                html[data-est-theme="dark"] .est-ticket-color-popup {
                    background-color: var(--est-theme-raised) !important;
                    border-color: var(--est-theme-border-strong) !important;
                    color: var(--est-theme-text) !important;
                }
                html[data-est-theme="dark"] .est-ticket-color-sidebar-trigger { background-color: transparent !important; border-color: transparent !important; color: var(--est-theme-text-secondary) !important; }
                html[data-est-theme="dark"] .est-ticket-color-sidebar-trigger:hover,
                html[data-est-theme="dark"] .est-ticket-color-sidebar-trigger:focus-visible { background-color: rgba(117,196,244,.12) !important; border-color: var(--est-theme-link) !important; color: var(--est-theme-text) !important; }
                html[data-est-theme="dark"] .est-ticket-color-tab-trigger { background-color: transparent !important; border: 0 !important; box-shadow: none !important; }
                html[data-est-theme="dark"] .est-ticket-color-tab-trigger:hover,
                html[data-est-theme="dark"] .est-ticket-color-tab-trigger:focus-visible { background-color: rgba(117,196,244,.1) !important; border: 0 !important; box-shadow: none !important; }
                html[data-est-theme="dark"] .est-ticket-color-popup { box-shadow: 0 8px 24px rgba(0,0,0,.38) !important; }
                html[data-est-theme="dark"] .est-ticket-color-swatch { box-shadow: 0 0 0 2px var(--est-theme-raised) !important; outline-color: var(--est-theme-border-strong) !important; }
                html[data-est-theme="dark"] .est-ticket-color-clear { background: var(--est-theme-surface) !important; color: var(--est-theme-text-secondary) !important; border-color: var(--est-theme-border-strong) !important; }
            `);
        }

        observeFrames() {
            if (typeof MutationObserver === 'undefined' || !document.documentElement) return;
            this.frameObserver = new MutationObserver(records => {
                this.updatePageScope();
                const hasRelevantNode = records.some(record => [...record.addedNodes].some(node =>
                    node.nodeType === Node.ELEMENT_NODE && (
                        node.matches('iframe, #doks-chat-plugin') || node.querySelector('iframe, #doks-chat-plugin')
                    )
                ));
                if (hasRelevantNode) this.applyToFrames();
            });
            this.frameObserver.observe(document.documentElement, { childList: true, subtree: true });
            this.updatePageScope();
            window.addEventListener('popstate', () => this.updatePageScope());
            this.applyToFrames();
        }

        updatePageScope() {
            const root = document.documentElement;
            if (!root) return;
            const pathname = location.pathname;
            if (this.lastScopePath === pathname) return;
            this.lastScopePath = pathname;
            const isFilterPage = /(?:^|\/)(?:search_filter|filter|filters)(?:\/|$)/i.test(pathname);
            if (isFilterPage && root.dataset.estFilterPage !== 'true') {
                root.dataset.estFilterPage = 'true';
            } else if (!isFilterPage && root.dataset.estFilterPage) {
                delete root.dataset.estFilterPage;
            }
        }

        applyToAssistantShadowRoots(rootDocument) {
            if (!rootDocument?.querySelectorAll) return;
            rootDocument.querySelectorAll('#doks-chat-plugin').forEach(host => {
                const shadowRoot = host.shadowRoot;
                if (!shadowRoot) return;
                let style = shadowRoot.querySelector('#est-dark-theme-shadow-styles');
                if (this.enabled) {
                    if (!style) {
                        style = rootDocument.createElement('style');
                        style.id = 'est-dark-theme-shadow-styles';
                        shadowRoot.prepend(style);
                    }
                    if (style.textContent !== this.assistantShadowStyles) style.textContent = this.assistantShadowStyles;
                    host.dataset.estTheme = 'dark';
                } else {
                    style?.remove();
                    delete host.dataset.estTheme;
                }
            });
        }

        observeFrameDocument(frameDocument) {
            if (this.frameDocumentObservers.has(frameDocument)) return;
            const observer = new MutationObserver(records => {
                const hasAppOrIframe = records.some(record => [...record.addedNodes].some(node =>
                    node.nodeType === Node.ELEMENT_NODE && (
                        node.matches('.app, iframe, #doks-chat-plugin') || node.querySelector('.app, iframe, #doks-chat-plugin')
                    )
                ));
                if (hasAppOrIframe) this.applyToFrames();
            });
            observer.observe(frameDocument.documentElement, { childList: true, subtree: true });
            this.frameDocumentObservers.set(frameDocument, observer);
        }

        applyToFrames() {
            this.applyToAssistantShadowRoots(document);
            const pendingFrames = [...document.querySelectorAll('iframe')];
            const visitedFrames = new WeakSet();
            for (let frameIndex = 0; frameIndex < pendingFrames.length; frameIndex++) {
                const frame = pendingFrames[frameIndex];
                if (visitedFrames.has(frame)) continue;
                visitedFrames.add(frame);
                if (!this.frameListeners.has(frame)) {
                    this.frameListeners.add(frame);
                    frame.addEventListener('load', () => this.applyToFrames());
                }

                let frameDocument;
                try { frameDocument = frame.contentDocument; } catch { continue; }
                if (!frameDocument?.documentElement) continue;
                this.observeFrameDocument(frameDocument);
                this.applyToAssistantShadowRoots(frameDocument);
                pendingFrames.push(...frameDocument.querySelectorAll('iframe'));
                const isAssistantFrame = Boolean(
                    frameDocument.querySelector('.app') || frameDocument.querySelector('#doks-chat-plugin')
                );
                const isContactCardFrame = frame.classList.contains('contact-card-drawer__iframe')
                    || /\/ru\/contacts\/user_card\//.test(frame.getAttribute('src') || '');
                if (!isAssistantFrame && !isContactCardFrame) continue;

                const frameRoot = frameDocument.documentElement;
                const styleId = isContactCardFrame ? 'est-dark-theme-contact-card-styles' : 'est-dark-theme-frame-styles';
                let style = frameDocument.getElementById(styleId);
                if (this.enabled) {
                    frameRoot.dataset.estTheme = 'dark';
                    if (!style) {
                        style = frameDocument.createElement('style');
                        style.id = styleId;
                        style.textContent = isContactCardFrame ? this.contactCardStyles : this.frameStyles;
                        (frameDocument.head || frameRoot).append(style);
                    }
                } else {
                    if (frameRoot.dataset.estTheme === 'dark') delete frameRoot.dataset.estTheme;
                    style?.remove();
                }
            }
        }

        apply() {
            const root = document.documentElement;
            if (!root) return;
            if (this.enabled) root.dataset.estTheme = 'dark';
            else delete root.dataset.estTheme;
            this.updatePageScope();
            this.applyToFrames();
            document.dispatchEvent(new CustomEvent('est-theme-change', { detail: { dark: this.enabled } }));
        }

        setEnabled(enabled) {
            this.enabled = Boolean(enabled);
            GM_setValue('est_module_dark_theme_enabled', this.enabled);
            this.apply();
        }
    }

    class CustomBackgroundsModule {
        constructor() {
            this.enabled = GM_getValue('est_module_custom_backgrounds_enabled', false) === true;
            this.strength = 100;
            this.images = { filters: null, tickets: null };
            this.imageDataUrls = { filters: null, tickets: null };
            this.dataUrlPromises = { filters: null, tickets: null };
            this.targets = { filters: null, tickets: null };
            this.pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
            this.targetObserver = null;
            this.targetRefreshTimer = null;
            this.imagesLoaded = false;
            this.installStyles();
            this.database = null;
            this.ready = this.enabled ? this.loadSavedImages() : Promise.resolve();
            this.apply();
            this.refreshTargets();
        }

        installStyles() {
            GM_addStyle(`
                html[data-est-background-filters="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="filters"] {
                    background-color: transparent !important;
                    background-image: var(--est-background-image-filters) !important;
                    background-repeat: no-repeat !important;
                    background-size: cover !important;
                    background-position: center top !important;
                }
                html[data-est-background-filters="true"][data-est-theme="dark"] [data-est-custom-background-target="filters"] {
                    background-color: transparent !important;
                    background-image: var(--est-background-image-filters) !important;
                    background-repeat: no-repeat !important;
                    background-size: cover !important;
                    background-position: center top !important;
                }
                html[data-est-background-filters="true"] [data-est-custom-background-target="filters"],
                html[data-est-background-filters="true"] [data-est-custom-background-target="filters"] .el-table,
                html[data-est-background-filters="true"] [data-est-custom-background-target="filters"] .el-table__inner-wrapper,
                html[data-est-background-filters="true"] [data-est-custom-background-target="filters"] .el-table__body-wrapper,
                html[data-est-background-filters="true"] [data-est-custom-background-target="filters"] .el-table__body,
                html[data-est-background-filters="true"] [data-est-custom-background-target="filters"] .el-table__empty-block,
                html[data-est-background-filters="true"] [data-est-custom-background-target="filters"] .el-scrollbar,
                html[data-est-background-filters="true"] [data-est-custom-background-target="filters"] .el-scrollbar__wrap,
                html[data-est-background-filters="true"] [data-est-custom-background-target="filters"] .el-scrollbar__view,
                html[data-est-background-filters="true"] [data-est-custom-background-target="filters"] .el-table__fixed,
                html[data-est-background-filters="true"] [data-est-custom-background-target="filters"] .el-table__fixed-right {
                    background-color: transparent !important;
                }
                html[data-est-background-filters="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="filters"] .el-table__body tr {
                    background-color: #ffffff !important;
                }
                html[data-est-background-filters="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="filters"] .el-table__body tr.el-table__row--striped {
                    background-color: #f5f8fb !important;
                }
                html[data-est-background-filters="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="filters"] .el-table__body tr > td.el-table__cell,
                html[data-est-background-filters="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="filters"] .el-table__body tr:hover > td.el-table__cell,
                html[data-est-background-filters="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="filters"] .el-table__body tr.hover-row > td.el-table__cell,
                html[data-est-background-filters="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="filters"] .el-table__body tr.hover-row:hover > td.el-table__cell,
                html[data-est-background-filters="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="filters"] .el-table__body tr.current-row > td.el-table__cell {
                    background-color: #ffffff !important;
                }
                html[data-est-background-filters="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="filters"] .el-table__body tr.el-table__row--striped > td.el-table__cell,
                html[data-est-background-filters="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="filters"] .el-table__body tr.el-table__row--striped:hover > td.el-table__cell,
                html[data-est-background-filters="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="filters"] .el-table__body tr.el-table__row--striped.hover-row > td.el-table__cell,
                html[data-est-background-filters="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="filters"] .el-table__body tr.el-table__row--striped.hover-row:hover > td.el-table__cell {
                    background-color: #f5f8fb !important;
                }
                html[data-est-background-filters="true"][data-est-theme="dark"] [data-est-custom-background-target="filters"] .el-table__body tr {
                    background-color: #19222d !important;
                }
                html[data-est-background-filters="true"][data-est-theme="dark"] [data-est-custom-background-target="filters"] .el-table__body tr.el-table__row--striped {
                    background-color: #1e2834 !important;
                }
                html[data-est-background-filters="true"][data-est-theme="dark"] [data-est-custom-background-target="filters"] .el-table__body tr > td.el-table__cell,
                html[data-est-background-filters="true"][data-est-theme="dark"] [data-est-custom-background-target="filters"] .el-table__body tr:hover > td.el-table__cell,
                html[data-est-background-filters="true"][data-est-theme="dark"] [data-est-custom-background-target="filters"] .el-table__body tr.hover-row > td.el-table__cell,
                html[data-est-background-filters="true"][data-est-theme="dark"] [data-est-custom-background-target="filters"] .el-table__body tr.hover-row:hover > td.el-table__cell,
                html[data-est-background-filters="true"][data-est-theme="dark"] [data-est-custom-background-target="filters"] .el-table__body tr.current-row > td.el-table__cell {
                    background-color: #19222d !important;
                }
                html[data-est-background-filters="true"][data-est-theme="dark"] [data-est-custom-background-target="filters"] .el-table__body tr.el-table__row--striped > td.el-table__cell,
                html[data-est-background-filters="true"][data-est-theme="dark"] [data-est-custom-background-target="filters"] .el-table__body tr.el-table__row--striped:hover > td.el-table__cell,
                html[data-est-background-filters="true"][data-est-theme="dark"] [data-est-custom-background-target="filters"] .el-table__body tr.el-table__row--striped.hover-row > td.el-table__cell,
                html[data-est-background-filters="true"][data-est-theme="dark"] [data-est-custom-background-target="filters"] .el-table__body tr.el-table__row--striped.hover-row:hover > td.el-table__cell {
                    background-color: #1e2834 !important;
                }
                html[data-est-background-ticket="true"]:not([data-est-theme="dark"]) [data-est-custom-background-target="tickets"] {
                    background-color: transparent !important;
                    background-image: var(--est-background-image-tickets) !important;
                    background-repeat: no-repeat !important;
                    background-size: cover !important;
                    background-position: center top !important;
                    background-attachment: scroll !important;
                }
                html[data-est-background-ticket="true"][data-est-theme="dark"] [data-est-custom-background-target="tickets"] {
                    background-color: transparent !important;
                    background-image: var(--est-background-image-tickets) !important;
                    background-repeat: no-repeat !important;
                    background-size: cover !important;
                    background-position: center top !important;
                    background-attachment: scroll !important;
                }
                html[data-est-background-ticket="true"] #ticket-app .ticket-conversation__message-meta {
                    display: table !important;
                    max-width: calc(100% - 16px) !important;
                    box-sizing: border-box !important;
                    margin-bottom: 4px !important;
                    padding: 3px 9px !important;
                    border: 1px solid transparent !important;
                    border-radius: 999px !important;
                    line-height: 15px !important;
                    white-space: normal !important;
                }
                html[data-est-background-ticket="true"] #ticket-app .ticket-conversation__message-meta_staff {
                    margin-left: auto !important;
                    margin-right: 0 !important;
                }
                html[data-est-background-ticket="true"] #ticket-app .ticket-conversation__message-meta_user,
                html[data-est-background-ticket="true"] #ticket-app .ticket-conversation__message-meta_comment {
                    margin-left: 0 !important;
                    margin-right: auto !important;
                }
                html[data-est-background-ticket="true"]:not([data-est-theme="dark"]) #ticket-app .ticket-conversation__message-meta {
                    color: #263746 !important;
                    background-color: #ffffff !important;
                    border-color: #d7e1e8 !important;
                    box-shadow: 0 1px 3px rgba(27,45,59,.12) !important;
                }
                html[data-est-background-ticket="true"][data-est-theme="dark"] #ticket-app .ticket-conversation__message-meta {
                    color: #edf3f8 !important;
                    background-color: #202b38 !important;
                    border-color: #455668 !important;
                    box-shadow: 0 1px 3px rgba(0,0,0,.24) !important;
                }
            `);
        }

        setTarget(area, element) {
            const previous = this.targets[area];
            if (previous === element) return;
            if (previous?.getAttribute('data-est-custom-background-target') === area) {
                previous.removeAttribute('data-est-custom-background-target');
            }
            this.targets[area] = element || null;
            if (element) element.setAttribute('data-est-custom-background-target', area);
        }

        isStoredImage(value) {
            return value != null && Object.prototype.toString.call(value) === '[object Blob]' &&
                typeof value.size === 'number' && typeof value.slice === 'function';
        }

        ensureDataUrl(area, blob) {
            if (!blob || this.imageDataUrls[area] || this.dataUrlPromises[area]) return;

            const reader = new FileReader();
            const pending = new Promise((resolve, reject) => {
                reader.onload = () => typeof reader.result === 'string'
                    ? resolve(reader.result)
                    : reject(new Error('Не удалось подготовить фон'));
                reader.onerror = () => reject(reader.error || new Error('Не удалось прочитать изображение'));
                reader.onabort = () => reject(new Error('Чтение изображения отменено'));
                reader.readAsDataURL(blob);
            });
            this.dataUrlPromises[area] = pending;

            pending.then(dataUrl => {
                if (this.images[area] !== blob) return;
                this.imageDataUrls[area] = dataUrl;
                if (this.enabled) {
                    document.documentElement?.style.setProperty(
                        `--est-background-image-${area}`,
                        `url("${dataUrl}")`
                    );
                }
            }).catch(error => {
                console.warn(`[EST] Custom ${area} background could not be prepared:`, error);
            }).finally(() => {
                if (this.dataUrlPromises[area] === pending) this.dataUrlPromises[area] = null;
            });
        }

        findFiltersTarget() {
            const content = document.querySelector('.ticket-list__content');
            if (content) return content;
            const table = Array.from(document.querySelectorAll('.el-table')).find(element =>
                element.querySelector('.ticket-list-column-title') && element.querySelector('.el-table__body-wrapper')
            );
            return table?.closest('.ticket-list') || table || null;
        }

        findTicketsTarget() {
            const message = document.querySelector('.ticket-conversation__message');
            if (!message) return document.querySelector('.ticket-conversation__messages, .ticket-conversation__list') || null;

            const conversation = message.closest('.ticket-conversation');
            const boundary = conversation || message.closest('#ticket-app') || message.parentElement;
            for (let element = message.parentElement; element; element = element.parentElement) {
                const style = this.pageWindow.getComputedStyle(element);
                const canScroll = /(auto|scroll|overlay)/.test(`${style.overflowY} ${style.overflow}`);
                if (canScroll && element.clientHeight > 120 && element.scrollHeight > element.clientHeight + 4) return element;
                if (element === boundary) break;
            }

            const knownList = conversation?.querySelector('.ticket-conversation__messages, .ticket-conversation__list, .ticket-conversation__body');
            return knownList || message.parentElement || conversation || null;
        }

        refreshTargets() {
            const hasFiltersImage = this.enabled && Boolean(this.images.filters);
            const hasTicketsImage = this.enabled && Boolean(this.images.tickets);
            this.setTarget('filters', hasFiltersImage ? this.findFiltersTarget() : null);
            this.setTarget('tickets', hasTicketsImage ? this.findTicketsTarget() : null);
            this.updateTargetObserver();
        }

        updateTargetObserver() {
            const shouldObserve = this.enabled && (this.images.filters || this.images.tickets);
            if (!shouldObserve) {
                this.targetObserver?.disconnect();
                this.targetObserver = null;
                if (this.targetRefreshTimer) clearTimeout(this.targetRefreshTimer);
                this.targetRefreshTimer = null;
                return;
            }
            if (this.targetObserver || typeof MutationObserver !== 'function') return;
            this.targetObserver = new MutationObserver(records => {
                const relevantTarget = '.ticket-list__content, .el-table, .ticket-conversation__message, .ticket-conversation__messages, .ticket-conversation__list, .ticket-conversation__body';
                const shouldRefresh = records.some(record =>
                    [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === Node.ELEMENT_NODE &&
                        (node.matches(relevantTarget) || node.querySelector(relevantTarget)))
                );
                if (!shouldRefresh) return;
                if (this.targetRefreshTimer) return;
                this.targetRefreshTimer = setTimeout(() => {
                    this.targetRefreshTimer = null;
                    this.refreshTargets();
                }, 100);
            });
            this.targetObserver.observe(document.documentElement || document, { childList: true, subtree: true });
        }

        openDatabase() {
            return new Promise((resolve, reject) => {
                if (!window.indexedDB) {
                    reject(new Error('Локальное хранилище изображений недоступно'));
                    return;
                }
                let request;
                try { request = window.indexedDB.open('eddy-support-toolkit-backgrounds', 1); }
                catch (error) { reject(error); return; }
                request.onupgradeneeded = () => {
                    const database = request.result;
                    if (!database.objectStoreNames.contains('images')) database.createObjectStore('images');
                };
                request.onsuccess = () => {
                    request.result.onversionchange = () => request.result.close();
                    resolve(request.result);
                };
                request.onerror = () => reject(request.error || new Error('Не удалось открыть хранилище изображений'));
                request.onblocked = () => reject(new Error('Хранилище изображений занято другой вкладкой'));
            });
        }

        getDatabase() {
            if (!this.database) this.database = this.openDatabase();
            return this.database;
        }

        readImage(area) {
            return this.getDatabase().then(database => new Promise((resolve, reject) => {
                const transaction = database.transaction('images', 'readonly');
                const request = transaction.objectStore('images').get(area);
                request.onsuccess = () => resolve(request.result || null);
                request.onerror = () => reject(request.error || new Error('Не удалось прочитать изображение'));
            }));
        }

        writeImage(area, blob) {
            return this.getDatabase().then(database => new Promise((resolve, reject) => {
                const transaction = database.transaction('images', 'readwrite');
                transaction.objectStore('images').put(blob, area);
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error || new Error('Не удалось сохранить изображение'));
                transaction.onabort = () => reject(transaction.error || new Error('Сохранение изображения отменено'));
            }));
        }

        deleteImage(area) {
            return this.getDatabase().then(database => new Promise((resolve, reject) => {
                const transaction = database.transaction('images', 'readwrite');
                transaction.objectStore('images').delete(area);
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => reject(transaction.error || new Error('Не удалось удалить изображение'));
                transaction.onabort = () => reject(transaction.error || new Error('Удаление изображения отменено'));
            }));
        }

        async loadSavedImages() {
            try {
                const [filters, tickets] = await Promise.all([
                    this.readImage('filters'),
                    this.readImage('tickets')
                ]);
                this.images.filters = this.isStoredImage(filters) ? filters : null;
                this.images.tickets = this.isStoredImage(tickets) ? tickets : null;
                this.storageError = null;
                this.imagesLoaded = true;
                this.apply();
            } catch (error) {
                this.storageError = error;
                console.warn('[EST] Custom backgrounds could not be loaded:', error);
            }
        }

        async prepareImage(file) {
            const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);
            if (!file || !allowedTypes.has(file.type)) throw new Error('Выберите PNG, JPG, WebP, GIF или AVIF');
            if (file.size > 15 * 1024 * 1024) throw new Error('Исходный файл должен быть меньше 15 МБ');
            if (typeof createImageBitmap !== 'function') throw new Error('Браузер не поддерживает обработку изображений');

            const bitmap = await createImageBitmap(file);
            const maxSide = 2560;
            const maxPixels = 4_194_304;
            const initialScale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height), Math.sqrt(maxPixels / (bitmap.width * bitmap.height)));
            const canvas = document.createElement('canvas');
            const context = canvas.getContext('2d');
            if (!context) {
                bitmap.close();
                throw new Error('Не удалось подготовить изображение');
            }
            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = 'high';

            try {
                let bestBlob = null;
                for (const scale of [1, .88, .76, .64]) {
                    canvas.width = Math.max(1, Math.round(bitmap.width * initialScale * scale));
                    canvas.height = Math.max(1, Math.round(bitmap.height * initialScale * scale));
                    context.imageSmoothingEnabled = true;
                    context.imageSmoothingQuality = 'high';
                    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                    let blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', .84));
                    if (!blob || blob.type !== 'image/webp') {
                        context.globalCompositeOperation = 'destination-over';
                        context.fillStyle = '#fff';
                        context.fillRect(0, 0, canvas.width, canvas.height);
                        context.globalCompositeOperation = 'source-over';
                        blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .82));
                    }
                    if (!blob) throw new Error('Не удалось сжать изображение');
                    if (!bestBlob || blob.size < bestBlob.size) bestBlob = blob;
                    if (blob.size <= 2 * 1024 * 1024) return blob;
                }
                if (bestBlob?.size <= 2 * 1024 * 1024) return bestBlob;
                throw new Error('После сжатия изображение всё ещё больше 2 МБ');
            } finally {
                canvas.width = 0;
                canvas.height = 0;
                bitmap.close();
            }
        }

        setEnabled(enabled) {
            this.enabled = Boolean(enabled);
            GM_setValue('est_module_custom_backgrounds_enabled', this.enabled);
            if (this.enabled && !this.imagesLoaded) {
                this.ready = this.loadSavedImages();
                this.refreshTargets();
            } else {
                this.apply();
            }
            return this.ready;
        }

        async setImage(area, file) {
            await this.ready;
            const blob = await this.prepareImage(file);
            await this.writeImage(area, blob);
            this.storageError = null;
            this.imageDataUrls[area] = null;
            this.dataUrlPromises[area] = null;
            this.images[area] = blob;
            GM_setValue(`est_custom_background_${area}_name`, file.name.slice(0, 100));
            this.apply();
            return blob;
        }

        async clearImage(area) {
            await this.ready;
            await this.deleteImage(area);
            this.storageError = null;
            this.images[area] = null;
            this.imageDataUrls[area] = null;
            this.dataUrlPromises[area] = null;
            GM_deleteValue(`est_custom_background_${area}_name`);
            this.apply();
        }

        apply() {
            const root = document.documentElement;
            if (!root) return;
            if (!this.enabled) {
                delete root.dataset.estBackgroundFilters;
                delete root.dataset.estBackgroundTicket;
                root.style.removeProperty('--est-background-image-filters');
                root.style.removeProperty('--est-background-image-tickets');
                this.refreshTargets();
                return;
            }

            for (const area of ['filters', 'tickets']) {
                const datasetKey = area === 'filters' ? 'estBackgroundFilters' : 'estBackgroundTicket';
                if (!this.images[area]) {
                    delete root.dataset[datasetKey];
                    root.style.removeProperty(`--est-background-image-${area}`);
                    continue;
                }
                root.dataset[datasetKey] = 'true';
                if (this.imageDataUrls[area]) {
                    const property = `--est-background-image-${area}`;
                    const image = `url("${this.imageDataUrls[area]}")`;
                    if (root.style.getPropertyValue(property) !== image) root.style.setProperty(property, image);
                } else {
                    root.style.removeProperty(`--est-background-image-${area}`);
                    this.ensureDataUrl(area, this.images[area]);
                }
            }
            this.refreshTargets();
        }

        bindSettings(page) {
            const toggle = page.querySelector('[data-est-backgrounds]');
            toggle.checked = this.enabled;
            toggle.addEventListener('change', async () => {
                await this.setEnabled(toggle.checked);
                ['filters', 'tickets'].forEach(refreshStatus);
            });

            const refreshStatus = area => {
                const status = page.querySelector(`[data-est-background-status="${area}"]`);
                const name = GM_getValue(`est_custom_background_${area}_name`, '');
                status.textContent = this.storageError
                    ? 'Локальное хранилище изображений недоступно'
                    : name || (this.images[area] ? 'Фон сохранён' : 'Фон не выбран');
                status.title = status.textContent;
            };
            this.ready.then(() => ['filters', 'tickets'].forEach(refreshStatus));
            ['filters', 'tickets'].forEach(area => {
                const input = page.querySelector(`[data-est-background-file="${area}"]`);
                const select = page.querySelector(`[data-est-background-select="${area}"]`);
                const remove = page.querySelector(`[data-est-background-remove="${area}"]`);
                const status = page.querySelector(`[data-est-background-status="${area}"]`);
                select.addEventListener('click', () => input.click());
                input.addEventListener('change', async () => {
                    const file = input.files?.[0];
                    if (!file) return;
                    status.textContent = 'Сжимаю и сохраняю…';
                    try {
                        const blob = await this.setImage(area, file);
                        status.textContent = `${file.name} · ${(blob.size / 1024).toFixed(0)} КБ`;
                        status.title = status.textContent;
                    } catch (error) {
                        status.textContent = error?.message || 'Не удалось сохранить фон';
                        status.title = status.textContent;
                    } finally {
                        input.value = '';
                    }
                });
                remove.addEventListener('click', async () => {
                    remove.disabled = true;
                    try {
                        await this.clearImage(area);
                        refreshStatus(area);
                    } catch (error) {
                        status.textContent = error?.message || 'Не удалось удалить фон';
                    } finally {
                        remove.disabled = false;
                    }
                });
                refreshStatus(area);
            });
        }
    }

    class SettingsPage {
        constructor(hotbar, sound, ticketColors, darkTheme, customBackgrounds) {
            this.hotbar = hotbar;
            this.sound = sound;
            this.ticketColors = ticketColors;
            this.darkTheme = darkTheme;
            this.customBackgrounds = customBackgrounds;
            this.observeMenu();
            document.addEventListener('click', event => {
                const link = event.target instanceof Element && event.target.closest('[data-est-settings]');
                if (!link) return;
                event.preventDefault();
                this.open();
            });
            document.addEventListener('click', event => {
                const target = event.target instanceof Element ? event.target : null;
                if (this.page && target && !this.page.contains(target) && target.closest('a,button,[role="tab"]')) {
                    this.close();
                }
            }, true);
            document.addEventListener('visibilitychange', () => {
                if (document.hidden) this.close();
            });
            window.addEventListener('popstate', () => this.close());
            window.addEventListener('hashchange', () => this.close());
            document.addEventListener('keydown', event => {
                if (event.key === 'Escape') this.close();
            });
        }

        bindModuleDisclosures(page) {
            page.querySelectorAll('[data-est-module-block]').forEach(block => {
                const toggle = block.querySelector('.est-settings-toggle');
                const disclosure = block.querySelector('.est-settings-disclosure');
                const panel = block.querySelector('.est-settings-module-options');
                const name = block.querySelector('.est-settings-module-name')?.textContent.trim() || 'модуля';
                if (!toggle || !disclosure || !panel) return;

                let expanded = false;
                const sync = () => {
                    if (!toggle.checked) expanded = false;
                    panel.hidden = !toggle.checked || !expanded;
                    disclosure.disabled = !toggle.checked;
                    disclosure.setAttribute('aria-expanded', String(expanded));
                    disclosure.setAttribute('aria-label', `${expanded ? 'Свернуть' : 'Развернуть'} настройки «${name}»`);
                };
                disclosure.addEventListener('click', () => {
                    if (!toggle.checked) return;
                    expanded = !expanded;
                    sync();
                });
                toggle.addEventListener('change', sync);
                sync();
            });
        }

        observeMenu() {
            const addLink = () => {
                const filterLink = document.querySelector('.profile__item[href="/ru/user_setting/search_filter/"]');
                if (!filterLink || filterLink.parentElement.querySelector('[data-est-settings]')) return;
                const link = document.createElement('a');
                link.className = 'profile__item';
                link.setAttribute('data-v-79065189', '');
                link.href = '#est-settings';
                link.dataset.estSettings = '';
                link.innerHTML = '<span data-v-79065189="" class="profile__name">Eddy Support Toolkit</span>';
                filterLink.after(link);
            };
            GM_addStyle(`
                .menu button.menu__item.est-theme-toggle {
                    appearance: none;
                    box-sizing: border-box;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: center;
                    gap: 3px;
                    width: 100%;
                    min-height: 52px;
                    margin: 0;
                    padding: 5px 2px;
                    border: 0;
                    background: transparent;
                    color: inherit;
                    font: inherit;
                    text-align: center;
                    cursor: pointer;
                }
                .menu button.menu__item.est-theme-toggle .est-theme-toggle__icon {
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    width: 22px;
                    height: 22px;
                }
                .menu button.menu__item.est-theme-toggle svg { display: block; width: 21px; height: 21px; }
                .menu button.menu__item.est-theme-toggle:focus-visible { outline: 2px solid #23869b; outline-offset: -2px; }
            `);

            const addThemeToggle = () => {
                const bottom = document.querySelector('.menu__items_bottom');
                const notifications = bottom?.querySelector('.menu__item_notifications');
                if (!bottom || !notifications) return;

                let button = bottom.querySelector('[data-est-theme-toggle]');
                if (!button) {
                    button = document.createElement('button');
                    button.type = 'button';
                    button.className = 'menu__item est-theme-toggle';
                    button.dataset.estThemeToggle = '';
                    button.innerHTML = '<span class="menu__item-icon est-theme-toggle__icon" aria-hidden="true"></span><span class="menu__item-name">Тема</span>';
                    button.addEventListener('click', () => this.darkTheme.setEnabled(!this.darkTheme.enabled));
                }
                if (button.nextElementSibling !== notifications) notifications.before(button);
                if (!button.dataset.estThemeState) this.syncMenuThemeToggle(button);
            };

            const mountMenuControls = () => {
                addLink();
                addThemeToggle();
            };
            const menuSelector = '.menu__items_bottom, .profile__item[href="/ru/user_setting/search_filter/"], [data-est-settings]';
            new MutationObserver(records => {
                if (mutationsTouch(records, menuSelector)) mountMenuControls();
            }).observe(document.body, { childList: true, subtree: true });
            document.addEventListener('est-theme-change', () => this.syncMenuThemeToggle());
            mountMenuControls();
        }

        syncMenuThemeToggle(button = document.querySelector('.menu__items_bottom [data-est-theme-toggle]')) {
            if (!button) return;
            const dark = this.darkTheme.enabled;
            if (button.dataset.estThemeState === (dark ? 'dark' : 'light')) return;
            button.dataset.estThemeState = dark ? 'dark' : 'light';
            const action = dark ? 'Включить светлую тему' : 'Включить тёмную тему';
            button.setAttribute('aria-label', action);
            button.setAttribute('aria-pressed', String(dark));
            button.title = action;

            const icon = button.querySelector('.est-theme-toggle__icon');
            if (!icon) return;
            const markup = dark
                ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"></path></svg>'
                : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.2 15.1A8.5 8.5 0 0 1 8.9 3.8 8.7 8.7 0 1 0 20.2 15.1Z"></path></svg>';
            if (icon.innerHTML !== markup) icon.innerHTML = markup;
        }

        open() {
            if (this.page) return;
            const page = document.createElement('section');
            page.className = 'est-settings-page';
            page.setAttribute('role', 'dialog');
            page.setAttribute('aria-modal', 'true');
            page.setAttribute('aria-labelledby', 'est-settings-title');
            page.innerHTML = `
                <div class="est-settings-shell">
                    <header class="est-settings-header">
                        <button class="est-settings-back" type="button">← Назад</button>
                        <h1 id="est-settings-title">Настройки Eddy Support Toolkit</h1>
                    </header>
                    <p class="est-settings-intro">Включай нужные модули. Их настройки сохраняются в Tampermonkey.</p>
                <section class="est-settings-modules" aria-label="Модули">
                        <div class="est-settings-module-block">
                            <label class="est-settings-module">
                                <span class="est-settings-module-name">Хотбар эмодзи</span>
                                <input class="est-settings-toggle" type="checkbox" role="switch" aria-label="Хотбар эмодзи" data-est-hotbar>
                            </label>
                        </div>
                        <div class="est-settings-module-block">
                            <label class="est-settings-module">
                                <span class="est-settings-module-name">Тёмная тема</span>
                                <input class="est-settings-toggle" type="checkbox" role="switch" aria-label="Тёмная тема" data-est-dark-theme>
                            </label>
                        </div>
                        <div class="est-settings-module-block" data-est-module-block>
                            <div class="est-settings-module">
                                <span class="est-settings-module-name">Кастомные фоны</span>
                                <button type="button" class="est-settings-disclosure" aria-label="Развернуть настройки модуля «Кастомные фоны»" aria-expanded="false" aria-controls="est-background-options"><span aria-hidden="true">⌄</span></button>
                                <input class="est-settings-toggle" type="checkbox" role="switch" aria-label="Кастомные фоны" data-est-backgrounds>
                            </div>
                            <div id="est-background-options" class="est-settings-module-options" data-est-background-options hidden>
                                <div class="est-settings-background-area">
                                    <div class="est-settings-background-title">Список заявок · один фон для всех фильтров</div>
                                    <input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" data-est-background-file="filters" hidden>
                                    <div class="est-settings-background-actions">
                                        <button type="button" class="est-settings-button" data-est-background-select="filters">Выбрать изображение</button>
                                        <button type="button" class="est-settings-button" data-est-background-remove="filters">Убрать</button>
                                    </div>
                                    <div class="est-settings-background-status" data-est-background-status="filters"></div>
                                </div>
                                <div class="est-settings-background-area">
                                    <div class="est-settings-background-title">Переписка в заявках</div>
                                    <input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" data-est-background-file="tickets" hidden>
                                    <div class="est-settings-background-actions">
                                        <button type="button" class="est-settings-button" data-est-background-select="tickets">Выбрать изображение</button>
                                        <button type="button" class="est-settings-button" data-est-background-remove="tickets">Убрать</button>
                                    </div>
                                    <div class="est-settings-background-status" data-est-background-status="tickets"></div>
                                </div>
                                <div class="est-settings-background-note">Картинка отображается за интерфейсом. Интерфейс сохраняет обычные непрозрачные цвета для удобной работы. Изображения уменьшаются максимум до 2560 px по длинной стороне и 4 Мп, сжимаются до 2 МБ перед сохранением.</div>
                            </div>
                        </div>
                        <div class="est-settings-module-block" data-est-module-block>
                            <div class="est-settings-module">
                                <span class="est-settings-module-name">Звук уведомлений</span>
                                <button type="button" class="est-settings-disclosure" aria-label="Развернуть настройки модуля «Звук уведомлений»" aria-expanded="false" aria-controls="est-sound-options"><span aria-hidden="true">⌄</span></button>
                                <input class="est-settings-toggle" type="checkbox" role="switch" aria-label="Звук уведомлений" data-est-sound>
                            </div>
                            <div id="est-sound-options" class="est-settings-module-options" data-est-sound-options hidden>
                                <label class="est-settings-option-label" for="est-sound-file">Звук уведомлений сайта</label>
                                <div class="est-settings-audio-actions">
                                    <input type="file" id="est-sound-file" accept="audio/*,.mp3,.wav,.ogg,.m4a" hidden>
                                    <button type="button" class="est-settings-button" data-est-sound-select>Выбрать файл</button>
                                    <button type="button" class="est-settings-button" data-est-sound-test>Проверить</button>
                                </div>
                                <div class="est-settings-sound-status" data-est-sound-status></div>
                                <label class="est-settings-volume">
                                    <span>Громкость <span data-est-volume-number></span></span>
                                    <input type="range" min="0" max="1" step="0.05" data-est-volume>
                                </label>
                                <button type="button" class="est-settings-reset" data-est-sound-reset>Вернуть стандартный звук</button>
                            </div>
                        </div>
                        <div class="est-settings-module-block" data-est-module-block>
                            <div class="est-settings-module">
                                <span class="est-settings-module-name">Цветовые метки заявок</span>
                                <button type="button" class="est-settings-disclosure" aria-label="Развернуть настройки модуля «Цветовые метки заявок»" aria-expanded="false" aria-controls="est-ticket-color-options"><span aria-hidden="true">⌄</span></button>
                                <input class="est-settings-toggle" type="checkbox" role="switch" aria-label="Цветовые метки заявок" data-est-ticket-colors>
                            </div>
                            <div id="est-ticket-color-options" class="est-settings-module-options" data-est-ticket-color-options hidden>
                                <div>Палитра <span class="est-settings-hint">ЛКМ — выбрать · ПКМ — удалить</span></div>
                                <div class="est-ticket-settings-palette" data-est-ticket-palette></div>
                                <input class="est-ticket-color-picker" type="color" value="#409eff" data-est-ticket-color-picker>
                                <label class="est-settings-volume">
                                    <span>Яркость подсветки <span data-est-ticket-brightness-value></span></span>
                                    <input type="range" min="5" max="60" step="1" data-est-ticket-brightness>
                                </label>
                            </div>
                        </div>
                    </section>
                    <footer class="est-settings-footer">Eddy Support Toolkit · v1.9.5</footer>
                </div>`;
            GM_addStyle(`
                .est-settings-page { position: fixed; z-index: 2147483000; top: 0; left: 294px; right: 0; bottom: 0; box-sizing: border-box; border-left: 1px solid #e4e7ed; overflow: auto; background: #fff; color: #303133; font: 14px/1.5 'Helvetica Neue',Helvetica,Arial,sans-serif; }
                .est-settings-shell { width: min(500px, calc(100% - 32px)); margin: 8px 29px; }
                .est-settings-header { display: flex; align-items: center; gap: 12px; padding-bottom: 12px; }
                .est-settings-header h1 { margin: 0; font-size: 18px; font-weight: 400; }
                .est-settings-back { padding: 5px 9px; border: 1px solid #dcdfe6; border-radius: 4px; background: #fff; color: #606266; cursor: pointer; }
                .est-settings-intro { display: none; }
                .est-settings-modules { border: 1px solid #dcdfe6; border-radius: 4px; background: #fff; padding: 0 10px; }
                .est-settings-module { min-height: 48px; display: flex; align-items: center; justify-content: space-between; gap: 8px; color: #606266; cursor: default; }
                label.est-settings-module { cursor: pointer; }
                .est-settings-module-name { flex: 1; }
                .est-settings-module-block { border-top: 1px solid #e7e8e9; }
                .est-settings-toggle { appearance: none; position: relative; flex: none; width: 40px; height: 20px; margin: 0; border: 0; border-radius: 10px; background: #dcdfe6; cursor: pointer; transition: background .2s; }
                .est-settings-toggle::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: transform .2s; }
                .est-settings-toggle:checked { background: #23869b; }
                .est-settings-toggle:checked::after { transform: translateX(20px); }
                .est-settings-toggle:focus-visible { outline: 2px solid #23869b; outline-offset: 2px; }
                .est-settings-disclosure { appearance: none; flex: none; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: 1px solid transparent; border-radius: 4px; background: transparent; color: #909399; cursor: pointer; transition: background .15s, color .15s, border-color .15s; }
                .est-settings-disclosure span { display: block; font-size: 19px; line-height: 1; transition: transform .18s ease; }
                .est-settings-disclosure[aria-expanded="true"] span { transform: rotate(180deg); }
                .est-settings-disclosure:hover:not(:disabled) { border-color: #dcdfe6; background: #f5f7fa; color: #23869b; }
                .est-settings-disclosure:disabled { opacity: .35; cursor: default; }
                .est-settings-disclosure:focus-visible { outline: 2px solid #23869b; outline-offset: 1px; }
                .est-settings-module-options { padding: 0 0 14px; color: #606266; font-size: 13px; }
                .est-settings-module-options[hidden] { display: none; }
                .est-settings-option-label { display: block; margin: 0 0 6px; }
                .est-settings-audio-actions { display: flex; gap: 8px; }
                .est-settings-button, .est-settings-reset { min-height: 28px; padding: 4px 9px; border: 1px solid #dcdfe6; border-radius: 4px; background: #fff; color: #606266; font: inherit; cursor: pointer; }
                .est-settings-button:hover, .est-settings-reset:hover { border-color: #23869b; color: #23869b; }
                .est-settings-sound-status { min-height: 18px; margin-top: 5px; color: #909399; font-size: 12px; overflow-wrap: anywhere; }
                .est-settings-volume { display: grid; gap: 3px; margin-top: 9px; }
                .est-settings-volume input { width: 100%; accent-color: #23869b; }
                .est-settings-background-area { padding: 8px 0 6px; border-bottom: 1px solid #e7e8e9; }
                .est-settings-background-title { margin-bottom: 6px; color: #606266; font-weight: 500; }
                .est-settings-background-actions { display: flex; flex-wrap: wrap; gap: 8px; }
                .est-settings-background-status { min-height: 18px; margin-top: 4px; color: #909399; font-size: 12px; overflow-wrap: anywhere; }
                .est-settings-background-note { margin-top: 9px; color: #909399; font-size: 12px; }
                .est-settings-reset { margin-top: 10px; }
                .est-settings-hint { color: #909399; font-size: 12px; }
                .est-ticket-settings-palette { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 7px; }
                .est-ticket-color-plus { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; border: 1px dashed #aeb4bc; border-radius: 4px; background: #fff; color: #606266; font: 20px/18px Arial,sans-serif; cursor: pointer; overflow: hidden; }
                .est-ticket-color-plus:hover { border-color: #23869b; color: #23869b; }
                .est-ticket-color-plus input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
                .est-settings-footer { margin-top: 12px; color: #909399; font-size: 12px; }
                @media (max-width: 760px) { .est-settings-page { left: 64px; } .est-settings-header { align-items: flex-start; flex-direction: column; gap: 10px; } .est-settings-shell { margin: 20px auto; } }
            `);
            page.querySelector('.est-settings-back').addEventListener('click', () => this.close());
            const checkbox = page.querySelector('[data-est-hotbar]');
            checkbox.checked = this.hotbar.enabled;
            checkbox.addEventListener('change', () => this.hotbar.setEnabled(checkbox.checked));
            const darkThemeToggle = page.querySelector('[data-est-dark-theme]');
            darkThemeToggle.checked = this.darkTheme.enabled;
            darkThemeToggle.addEventListener('change', () => {
                this.darkTheme.setEnabled(darkThemeToggle.checked);
            });
            this.customBackgrounds.bindSettings(page);
            const soundToggle = page.querySelector('[data-est-sound]');
            soundToggle.checked = this.sound.moduleEnabled;
            soundToggle.addEventListener('change', () => {
                this.sound.setModuleEnabled(soundToggle.checked);
            });
            this.sound.bindSettings(page);
            this.ticketColors.bindSettings(page);
            this.bindModuleDisclosures(page);
            document.body.append(page);
            this.page = page;
        }

        close() {
            this.page?.remove();
            this.page = null;
        }
    }

    const darkTheme = new DarkTheme();
    const customBackgrounds = new CustomBackgroundsModule();

    function initializeToolkit() {
        const hotbar = new EmojiHotbar();
        const ticketColors = new TicketColorModule();
        new SettingsPage(hotbar, sound, ticketColors, darkTheme, customBackgrounds);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initializeToolkit, { once: true });
    } else {
        initializeToolkit();
    }
})();
