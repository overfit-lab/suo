import { useEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightSpecialChars,
  keymap,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { syntaxHighlighting } from "@codemirror/language";
import { classHighlighter } from "@lezer/highlight";
import { languages } from "./codeLanguages";
import "../styles/codeEditor.css";

const theme = EditorView.theme({
  "&": {
    backgroundColor: "transparent",
    color: "var(--ink)",
    fontSize: "13px",
  },
  ".cm-scroller": {
    fontFamily: "ui-monospace, monospace",
    lineHeight: "1.6",
    overflow: "auto",
  },
  ".cm-content": {
    padding: "0.75rem",
    caretColor: "var(--ink)",
    fontFamily: "ui-monospace, monospace",
  },
  ".cm-line": { padding: "0" },
  "&.cm-focused": { outline: "none" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    { backgroundColor: "var(--selected)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--ink)" },
  ".cm-placeholder": { color: "var(--muted)" },
});

type CodeLanguage = keyof typeof languages | "text";

export function CodeEditor({
  value,
  onChange,
  readOnly = false,
  label,
  language = "text",
  className,
  autoFocus = false,
  dir,
}: {
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  label?: string;
  language?: CodeLanguage;
  className?: string;
  autoFocus?: boolean;
  dir?: "ltr" | "rtl" | "auto";
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };

  useEffect(() => {
    if (!host.current) return;
    const extensions = [
      EditorView.lineWrapping,
      drawSelection(),
      dropCursor(),
      highlightSpecialChars(),
      history(),
      keymap.of([...defaultKeymap, ...historyKeymap]),
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
      theme,
      syntaxHighlighting(classHighlighter),
      language === "text" ? [] : languages[language],
      EditorView.contentAttributes.of({
        ...(label ? { "aria-label": label } : {}),
        "aria-readonly": String(readOnly),
        spellcheck: "false",
        autocapitalize: "off",
        autocomplete: "off",
      }),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) return;
        latest.current.onChange?.(update.state.doc.toString());
      }),
    ];
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: latest.current.value,
        extensions,
      }),
    });
    view.current = editor;
    if (autoFocus) editor.focus();
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, [language, readOnly, label, autoFocus]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const current = editor.state.doc.toString();
    if (current === value) return;
    editor.dispatch({
      changes: { from: 0, to: current.length, insert: value },
    });
  }, [value]);

  return (
    <div
      ref={host}
      className={"code-editor" + (className ? " " + className : "")}
      data-suo-slot="syntax"
      data-readonly={readOnly || undefined}
      data-language={language}
      dir={dir}
    />
  );
}
