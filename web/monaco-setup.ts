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
    'editor.background': '#161b24',
    'editor.foreground': '#d8dde5',
    'editorGutter.background': '#161b24',
    'editorLineNumber.foreground': '#46505f',
    'editorLineNumber.activeForeground': '#d49b4b',
    'editorCursor.foreground': '#d49b4b',
    'editor.selectionBackground': '#d49b4b29',
    'editor.inactiveSelectionBackground': '#d49b4b1a',
    'editor.lineHighlightBackground': '#1e2431',
    'editorIndentGuide.background1': '#2b3342',
    'editorIndentGuide.background2': '#232a38',
    'editorIndentGuide.activeBackground1': '#465163',
    'editorWidget.background': '#222937',
    'editorWidget.border': '#2e3542',
    'editorSuggestWidget.background': '#222937',
    'editorSuggestWidget.border': '#2e3542',
    'editorHoverWidget.background': '#222937',
    'editorHoverWidget.border': '#2e3542',
    'editorOverviewRuler.background': '#161b24',
    'editorBracketMatch.background': '#d49b4b22',
    'editorBracketMatch.border': '#d49b4b59',
    'editorError.foreground': '#f07178',
    'editorWarning.foreground': '#e9b45b',
    'editorInfo.foreground': '#d49b4b',
    'scrollbarSlider.background': '#39424f88',
    'scrollbarSlider.hoverBackground': '#4a5568aa',
    'scrollbarSlider.activeBackground': '#5a6880aa',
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
    'editorLineNumber.activeForeground': '#965814',
    'editorCursor.foreground': '#965814',
    'editor.selectionBackground': '#96581424',
    'editor.inactiveSelectionBackground': '#96581414',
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
    'editorBracketMatch.background': '#9658141f',
    'editorBracketMatch.border': '#96581459',
    'editorError.foreground': '#cf4f57',
    'editorWarning.foreground': '#a8741f',
    'editorInfo.foreground': '#965814',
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