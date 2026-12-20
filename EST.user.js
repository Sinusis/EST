// ==UserScript==
// @name         Eddy Support Toolkit
// @namespace    https://helpdeskeddy.com/userscripts/est
// @version      1.7.17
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
                    border-radius: 6px; background: #fafafa; cursor: pointer;
                    display: flex; align-items: center; justify-content: center;
                    font: inherit; font-size: 16px; transition: .15s ease;
                }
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
            this.domObserver ||= new MutationObserver(() => {
                if (this.enabled) {
                    if (!this.panel?.isConnected || !this.editor?.isConnected) this.tryMount();
                } else {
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
            button.setAttribute('aria-label', `Эмодзи ${emoji}`);

            button.addEventListener('click', () => {
                if (this.activeRemoveBtn) return this.resetRemoveState();
                this.insertEmoji(emoji);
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
                    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
                    this.buffer = await this.context.decodeAudioData(bytes.buffer.slice(0));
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
                .el-table__body tr.est-ticket-color-marked > td { background-image: linear-gradient(90deg, var(--est-ticket-mark-gradient)) !important; background-size: var(--est-ticket-mark-width) 100% !important; background-position: var(--est-ticket-mark-offset, 0px) 0 !important; background-repeat: no-repeat !important; background-origin: border-box !important; background-clip: border-box !important; }
                .ticket-tabs .ticket-tabs__tab.est-ticket-color-tab-marked, .ticket-tabs__show-more-popper .ticket-tabs__more-tab.est-ticket-color-tab-marked { background-image: linear-gradient(90deg, var(--est-ticket-tab-gradient)) !important; background-color: transparent !important; }
                .est-ticket-color-popup { position: fixed !important; z-index: 2147483001 !important; display: flex !important; align-items: center !important; gap: 6px !important; padding: 8px !important; border: 1px solid #dcdfe6 !important; border-radius: 6px !important; background: #fff !important; box-shadow: 0 2px 12px #0002 !important; visibility: visible; }
                .est-ticket-color-swatch { flex: none !important; width: 20px !important; height: 20px !important; padding: 0 !important; border: 1px solid #c0c4cc !important; border-radius: 5px !important; box-shadow: 0 0 0 2px #fff !important; outline: 1px solid #dcdfe6 !important; cursor: pointer !important; }
                .est-ticket-color-clear { flex: none !important; width: 20px !important; height: 20px !important; padding: 0 !important; border: 1px solid #dcdfe6 !important; border-radius: 4px !important; background: #fff !important; color: #606266 !important; font-size: 16px !important; line-height: 16px !important; cursor: pointer !important; }
            `);
        }

        observe() {
            this.observer = new MutationObserver(() => this.renderRows());
            this.observer.observe(document.body, { childList: true, subtree: true });
            window.addEventListener('resize', () => this.renderRows(), { passive: true });
            document.addEventListener('click', event => {
                if (!event.target.closest('.est-ticket-color-popup,.est-ticket-color-trigger')) this.closePopup();
            });
            this.renderRows();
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
        }

        renderTabs() {
            const roots = document.querySelectorAll('.ticket-topbar__tabs .ticket-tabs, .ticket-tabs');
            const root = Array.from(roots).find(element => Array.isArray(element.__vue__?.ticketTabs));
            const vm = root?.__vue__;
            if (!vm) return;

            const paintTab = (element, tab) => {
                if (!element || !tab || tab.type !== 'ticket') {
                    element?.classList.remove('est-ticket-color-tab-marked');
                    element?.style.removeProperty('--est-ticket-tab-gradient');
                    return;
                }
                const color = this.enabled ? this.assignments[String(tab.id)] : null;
                const rgb = color && this.hexToRgb(color);
                if (!rgb) {
                    element.classList.remove('est-ticket-color-tab-marked');
                    element.style.removeProperty('--est-ticket-tab-gradient');
                    return;
                }
                const alpha = this.brightness / 100;
                element.classList.add('est-ticket-color-tab-marked');
                element.style.setProperty('--est-ticket-tab-gradient', `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha}) 0%, #fff 100%`);
            };

            const visibleTabs = Array.isArray(vm.tabsList) ? vm.tabsList : vm.ticketTabs.slice(0, vm.maxTabs);
            const visibleElements = Array.from(root.children).filter(element => element.classList.contains('ticket-tabs__tab'));
            visibleElements.forEach((element, index) => paintTab(element, visibleTabs[index]));

            const overflowTabs = Array.isArray(vm.overflowTabs) ? vm.overflowTabs : vm.ticketTabs.slice(visibleTabs.length);
            const overflowElements = document.querySelectorAll('.ticket-tabs__show-more-popper .ticket-tabs__more-tab');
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
            row.style.setProperty('--est-ticket-mark-width', `${rowRect.width}px`);
            for (const cell of row.children) {
                cell.style.setProperty('--est-ticket-mark-offset', `${rowRect.left - cell.getBoundingClientRect().left}px`);
            }
            const alpha = this.brightness / 100;
            row.classList.add('est-ticket-color-marked');
            row.style.setProperty('--est-ticket-mark-gradient', `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha}) 0%, #fff 100%`);
        }

        openPopup(button, row, id) {
            this.closePopup();
            const popup = document.createElement('div');
            popup.className = 'est-ticket-color-popup';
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
            const leftCandidate = rect.left - popupRect.width - gap;
            const rightCandidate = rect.right + gap;
            const left = leftCandidate >= margin
                ? leftCandidate
                : Math.min(rightCandidate, innerWidth - popupRect.width - margin);
            const top = Math.max(margin, Math.min(innerHeight - popupRect.height - margin,
                rect.top + (rect.height - popupRect.height) / 2));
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

        bindSettings(page) {
            const toggle = page.querySelector('[data-est-ticket-colors]');
            const options = page.querySelector('[data-est-ticket-color-options]');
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
            options.hidden = !this.enabled;
            toggle.addEventListener('change', () => {
                this.setEnabled(toggle.checked);
                options.hidden = !toggle.checked;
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

    class SettingsPage {
        constructor(hotbar, sound, ticketColors) {
            this.hotbar = hotbar;
            this.sound = sound;
            this.ticketColors = ticketColors;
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
            new MutationObserver(addLink).observe(document.body, { childList: true, subtree: true });
            addLink();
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
                        <label class="est-settings-module">
                            <span class="est-settings-module-name">Хотбар эмодзи</span>
                            <input class="est-settings-toggle" type="checkbox" role="switch" aria-label="Хотбар эмодзи" data-est-hotbar>
                        </label>
                        <div class="est-settings-module-block">
                            <label class="est-settings-module">
                                <span class="est-settings-module-name">Звук уведомлений</span>
                                <input class="est-settings-toggle" type="checkbox" role="switch" aria-label="Звук уведомлений" data-est-sound>
                            </label>
                            <div class="est-settings-module-options" data-est-sound-options hidden>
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
                        <div class="est-settings-module-block">
                            <label class="est-settings-module">
                                <span class="est-settings-module-name">Цветовые метки заявок</span>
                                <input class="est-settings-toggle" type="checkbox" role="switch" aria-label="Цветовые метки заявок" data-est-ticket-colors>
                            </label>
                            <div class="est-settings-module-options" data-est-ticket-color-options hidden>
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
                    <footer class="est-settings-footer">Eddy Support Toolkit · v1.7.17</footer>
                </div>`;
            GM_addStyle(`
                .est-settings-page { position: fixed; z-index: 2147483000; top: 0; left: 294px; right: 0; bottom: 0; box-sizing: border-box; border-left: 1px solid #e4e7ed; overflow: auto; background: #fff; color: #303133; font: 14px/1.5 'Helvetica Neue',Helvetica,Arial,sans-serif; }
                .est-settings-shell { width: min(500px, calc(100% - 32px)); margin: 8px 29px; }
                .est-settings-header { display: flex; align-items: center; gap: 12px; padding-bottom: 12px; }
                .est-settings-header h1 { margin: 0; font-size: 18px; font-weight: 400; }
                .est-settings-back { padding: 5px 9px; border: 1px solid #dcdfe6; border-radius: 4px; background: #fff; color: #606266; cursor: pointer; }
                .est-settings-intro { display: none; }
                .est-settings-modules { border: 1px solid #dcdfe6; border-radius: 4px; background: #fff; padding: 0 10px; }
                .est-settings-module { min-height: 48px; display: flex; align-items: center; justify-content: space-between; gap: 16px; color: #606266; cursor: pointer; }
                .est-settings-module-name { flex: 1; }
                .est-settings-module-block { border-top: 1px solid #e7e8e9; }
                .est-settings-toggle { appearance: none; position: relative; flex: none; width: 40px; height: 20px; margin: 0; border: 0; border-radius: 10px; background: #dcdfe6; cursor: pointer; transition: background .2s; }
                .est-settings-toggle::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; transition: transform .2s; }
                .est-settings-toggle:checked { background: #23869b; }
                .est-settings-toggle:checked::after { transform: translateX(20px); }
                .est-settings-toggle:focus-visible { outline: 2px solid #23869b; outline-offset: 2px; }
                .est-settings-module-options { padding: 0 0 14px; color: #606266; font-size: 13px; }
                .est-settings-module-options[hidden] { display: none; }
                .est-settings-option-label { display: block; margin: 0 0 6px; }
                .est-settings-audio-actions { display: flex; gap: 8px; }
                .est-settings-button, .est-settings-reset { min-height: 28px; padding: 4px 9px; border: 1px solid #dcdfe6; border-radius: 4px; background: #fff; color: #606266; font: inherit; cursor: pointer; }
                .est-settings-button:hover, .est-settings-reset:hover { border-color: #23869b; color: #23869b; }
                .est-settings-sound-status { min-height: 18px; margin-top: 5px; color: #909399; font-size: 12px; overflow-wrap: anywhere; }
                .est-settings-volume { display: grid; gap: 3px; margin-top: 9px; }
                .est-settings-volume input { width: 100%; accent-color: #23869b; }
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
            const soundToggle = page.querySelector('[data-est-sound]');
            const soundOptions = page.querySelector('[data-est-sound-options]');
            soundToggle.checked = this.sound.moduleEnabled;
            soundOptions.hidden = !soundToggle.checked;
            soundToggle.addEventListener('change', () => {
                this.sound.setModuleEnabled(soundToggle.checked);
                soundOptions.hidden = !soundToggle.checked;
            });
            this.sound.bindSettings(page);
            this.ticketColors.bindSettings(page);
            document.body.append(page);
            this.page = page;
        }

        close() {
            this.page?.remove();
            this.page = null;
        }
    }

    function initializeToolkit() {
        const hotbar = new EmojiHotbar();
        const ticketColors = new TicketColorModule();
        new SettingsPage(hotbar, sound, ticketColors);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initializeToolkit, { once: true });
    } else {
        initializeToolkit();
    }
})();
