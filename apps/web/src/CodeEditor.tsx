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
import {
  HighlightStyle,
  StreamLanguage,
  syntaxHighlighting,
} from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { javascript } from "@codemirror/legacy-modes/mode/javascript";
import { tags } from "@lezer/highlight";
import "./codeEditor.css";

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
    { backgroundColor: "var(--mint)" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--ink)" },
  ".cm-placeholder": { color: "var(--muted)" },
});

const highlight = HighlightStyle.define([
  { tag: tags.comment, color: "var(--muted)", fontStyle: "italic" },
  { tag: tags.keyword, color: "var(--accent)", fontWeight: "600" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--accent)" },
  { tag: [tags.number, tags.bool, tags.atom], color: "var(--accent)" },
  { tag: [tags.variableName, tags.definition(tags.variableName)], color: "var(--ink)" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--ink)" },
  { tag: tags.operator, color: "var(--muted)" },
  { tag: tags.meta, color: "var(--muted)" },
]);

export type CodeLanguage = "shell" | "javascript" | "text";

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
      syntaxHighlighting(highlight),
      language === "shell"
        ? StreamLanguage.define(shell)
        : language === "javascript"
          ? StreamLanguage.define(javascript)
          : [],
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
      data-readonly={readOnly || undefined}
      data-language={language}
      dir={dir}
    />
  );
}
