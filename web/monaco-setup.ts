// Local Monaco bundling: no CDN, works offline (local-first requirement).
import * as monaco from 'monaco-editor';
import { loader } from '@monaco-editor/react';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

loader.config({ monaco });

// Editor themes tuned to the workstation palette. Syntax token colors are
// inherited from the VS bases (familiar, readable); we restyle only the chrome
// — ground, gutter, cursor, selection, line highlight — so the editor reads as
// one surface with the rest of the app instead of a floating white box.
monaco.editor.defineTheme('dap-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#0d1014',
    'editor.foreground': '#d8dde5',
    'editorGutter.background': '#0d1014',
    'editorLineNumber.foreground': '#3e4653',
    'editorLineNumber.activeForeground': '#8b7cff',
    'editorCursor.foreground': '#8b7cff',
    'editor.selectionBackground': '#8b7cff2e',
    'editor.inactiveSelectionBackground': '#8b7cff1a',
    'editor.lineHighlightBackground': '#141924',
    'editorIndentGuide.background1': '#222933',
    'editorIndentGuide.background2': '#1b212b',
    'editorIndentGuide.activeBackground1': '#3a4350',
    'editorWidget.background': '#171b22',
    'editorWidget.border': '#262c35',
    'editorSuggestWidget.background': '#171b22',
    'editorSuggestWidget.border': '#262c35',
    'editorHoverWidget.background': '#171b22',
    'editorHoverWidget.border': '#262c35',
    'editorOverviewRuler.background': '#0d1014',
    'editorBracketMatch.background': '#8b7cff22',
    'editorBracketMatch.border': '#8b7cff59',
    'editorError.foreground': '#f07178',
    'editorWarning.foreground': '#e9b45b',
    'editorInfo.foreground': '#8b7cff',
    'scrollbarSlider.background': '#2a313c88',
    'scrollbarSlider.hoverBackground': '#3a4350aa',
    'scrollbarSlider.activeBackground': '#4a5568aa',
  },
});

monaco.editor.defineTheme('dap-light', {
  base: 'vs',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#ffffff',
    'editor.foreground': '#1a1e24',
    'editorGutter.background': '#ffffff',
    'editorLineNumber.foreground': '#b8bec9',
    'editorLineNumber.activeForeground': '#6c5ce7',
    'editorCursor.foreground': '#6c5ce7',
    'editor.selectionBackground': '#6c5ce726',
    'editor.inactiveSelectionBackground': '#6c5ce714',
    'editor.lineHighlightBackground': '#f5f6f9',
    'editorIndentGuide.background1': '#e4e7ec',
    'editorIndentGuide.background2': '#edeff3',
    'editorIndentGuide.activeBackground1': '#c9cfd9',
    'editorWidget.background': '#ffffff',
    'editorWidget.border': '#dcdfe6',
    'editorSuggestWidget.background': '#ffffff',
    'editorSuggestWidget.border': '#dcdfe6',
    'editorHoverWidget.background': '#ffffff',
    'editorHoverWidget.border': '#dcdfe6',
    'editorOverviewRuler.background': '#ffffff',
    'editorBracketMatch.background': '#6c5ce71f',
    'editorBracketMatch.border': '#6c5ce759',
    'editorError.foreground': '#cf4f57',
    'editorWarning.foreground': '#a8741f',
    'editorInfo.foreground': '#6c5ce7',
    'scrollbarSlider.background': '#c9cfd966',
    'scrollbarSlider.hoverBackground': '#b8bfc988',
    'scrollbarSlider.activeBackground': '#a8b0bc99',
  },
});

/** Theme name matching the active document theme. */
export function dapMonacoTheme(): 'dap-dark' | 'dap-light' {
  return document.documentElement.dataset.theme === 'light' ? 'dap-light' : 'dap-dark';
}

export { monaco };