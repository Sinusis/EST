// ==UserScript==
// @name         Eddy Support Toolkit
// @namespace    https://helpdeskeddy.com/userscripts/est
// @version      1.5.1
// @description  Toolkit and optional modules for HelpDeskEddy.
// @homepageURL  https://github.com/Sinusis/EST
// @supportURL   https://github.com/Sinusis/EST/issues
// @downloadURL  https://raw.githubusercontent.com/Sinusis/EST/main/EST.user.js
// @updateURL    https://raw.githubusercontent.com/Sinusis/EST/main/EST.user.js
// @match        https://docsinbox.helpdeskeddy.com/ru/*
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @run-at       document-end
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
            if (!this.enabled) return;
            this.injectStyles();
            this.observeDOM();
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

            this.domObserver?.disconnect();
            this.editorObserver?.disconnect();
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
                if (!this.panel?.isConnected || !this.editor?.isConnected) this.tryMount();
            });
            this.domObserver.observe(document.body, { childList: true, subtree: true });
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

            document.querySelector('.ticket-editor__plugin_emoji')?.remove();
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

    class SettingsPage {
        constructor(hotbar) {
            this.hotbar = hotbar;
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
                    <section class="est-settings-card">
                        <div>
                            <h2>Хотбар эмодзи</h2>
                            <p>Панель эмодзи в редакторе ответа на заявку.</p>
                        </div>
                        <label class="est-settings-switch">
                            <input type="checkbox" data-est-hotbar>
                            <span>Включён</span>
                        </label>
                    </section>
                    <footer class="est-settings-footer">Eddy Support Toolkit · v1.4</footer>
                </div>`;
            GM_addStyle(`
                .est-settings-page { position: fixed; z-index: 1000; top: 0; left: 294px; right: 0; bottom: 0; overflow: auto; background: #fff; color: #303133; font: 14px/1.5 Arial,sans-serif; }
                .est-settings-shell { width: min(760px, calc(100% - 32px)); margin: 40px auto; }
                .est-settings-header { display: flex; align-items: center; gap: 20px; border-bottom: 1px solid #dcdfe6; padding-bottom: 18px; }
                .est-settings-header h1 { margin: 0; font-size: 24px; font-weight: 600; }
                .est-settings-back { padding: 8px 12px; border: 1px solid #dcdfe6; border-radius: 6px; background: #fff; cursor: pointer; }
                .est-settings-intro { color: #606266; margin: 20px 0; }
                .est-settings-card { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 20px; border: 1px solid #dcdfe6; border-radius: 8px; background: #fff; }
                .est-settings-card h2 { margin: 0 0 4px; font-size: 17px; }
                .est-settings-card p { margin: 0; color: #606266; }
                .est-settings-switch { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
                .est-settings-switch input { width: 18px; height: 18px; }
                .est-settings-footer { margin-top: 24px; color: #909399; font-size: 12px; }
                @media (max-width: 760px) { .est-settings-page { left: 64px; } .est-settings-header { align-items: flex-start; flex-direction: column; gap: 10px; } .est-settings-shell { margin: 20px auto; } }
            `);
            page.querySelector('.est-settings-back').addEventListener('click', () => this.close());
            const checkbox = page.querySelector('[data-est-hotbar]');
            checkbox.checked = this.hotbar.enabled;
            checkbox.addEventListener('change', () => this.hotbar.setEnabled(checkbox.checked));
            document.body.append(page);
            this.page = page;
        }

        close() {
            this.page?.remove();
            this.page = null;
        }
    }

    const hotbar = new EmojiHotbar();
    new SettingsPage(hotbar);
    installFilterSeparators();

    function installFilterSeparators() {
        GM_addStyle(`
            .est-filter-divider-before,
            .est-filter-divider-after { position: relative !important; }
            .est-filter-divider-before { margin-top: 9px !important; }
            .est-filter-divider-after { margin-bottom: 9px !important; }
            .est-filter-divider-before::before,
            .est-filter-divider-after::after {
                content: ''; position: absolute; left: 0; right: 0;
                border-top: 1px solid #dfe3e8; pointer-events: none;
            }
            .est-filter-divider-before::before { top: -5px; }
            .est-filter-divider-after::after { bottom: -5px; }
        `);

        const decorate = () => {
            for (const link of document.querySelectorAll('a[href*="/ru/ticket/list/filter/id/"]')) {
                const label = link.textContent.replace(/\s+/g, ' ').trim();
                if (label.includes('Мои')) link.classList.add('est-filter-divider-after');
                if (['Неприсвоенные Л2', 'Даниил Алиферович', 'Ключевые клиенты'].some(name => label.includes(name))) {
                    link.classList.add('est-filter-divider-before');
                }
            }
        };

        decorate();
        new MutationObserver(decorate).observe(document.body, { childList: true, subtree: true });
    }
})();







