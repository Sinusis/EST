// ==UserScript==
// @name         Eddy Support Toolkit
// @namespace    https://helpdeskeddy.com/userscripts/est
// @version      1.0
// @description  Modular userscript toolkit for HelpDeskEddy. Current module: emoji hotbar.
// @homepageURL  https://github.com/Sinusis/EST
// @supportURL   https://github.com/Sinusis/EST/issues
// @downloadURL  https://raw.githubusercontent.com/Sinusis/EST/main/EST.user.js
// @updateURL    https://raw.githubusercontent.com/Sinusis/EST/main/EST.user.js
// @match        https://docsinbox.helpdeskeddy.com/ru/ticket/*
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @run-at       document-end
// ==/UserScript==

(() => {
    'use strict';

    const STORAGE_KEY = 'emoji_hotbar_native_v96';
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

            this.editor = null;
            this.panel = null;
            this.nativeWrapper = null;
            this.editorObserver = null;
            this.activeRemoveBtn = null;
            this.removeTimeout = null;
            this.lastEditorText = '';

            this.injectStyles();
            this.observeDOM();
            this.tryMount();
            document.addEventListener('click', event => {
                if (this.activeRemoveBtn && !(event.target instanceof Element && event.target.closest('.emoji-btn'))) {
                    this.resetRemoveState();
                }
            });
        }

        injectStyles() {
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
            new MutationObserver(() => {
                if (!this.panel?.isConnected || !this.editor?.isConnected) this.tryMount();
            }).observe(document.body, { childList: true, subtree: true });
        }

        tryMount() {
            if (this.panel?.isConnected && this.editor?.isConnected) return;
            this.panel?.remove();

            const editor = document.querySelector('.ck-editor__editable[contenteditable="true"]');
            const nativeWrapper = document.querySelector('.ticket-editor__emoji-box') || this.nativeWrapper;
            const wrapper = editor?.closest('.ticket-editor__ckeditor') || editor?.parentNode;
            if (!editor || !nativeWrapper || !wrapper) return;

            this.editorObserver?.disconnect();
            this.editor = editor;
            this.nativeWrapper = nativeWrapper;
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

    new EmojiHotbar();
})();






