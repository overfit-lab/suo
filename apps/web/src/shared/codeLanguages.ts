import { StreamLanguage } from "@codemirror/language";
import { css } from "@codemirror/legacy-modes/mode/css";
import {
  javascript,
  json,
  typescript,
} from "@codemirror/legacy-modes/mode/javascript";
import { python } from "@codemirror/legacy-modes/mode/python";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { html, xml } from "@codemirror/legacy-modes/mode/xml";
import { tags } from "@lezer/highlight";
import "../styles/syntax.css";

const js = StreamLanguage.define(javascript);
const ts = StreamLanguage.define(typescript);
const sh = StreamLanguage.define(shell);
const py = StreamLanguage.define(python);

export const languages = {
  javascript: js,
  js,
  mjs: js,
  typescript: ts,
  ts,
  shell: sh,
  bash: sh,
  sh,
  python: py,
  py,
  json: StreamLanguage.define({
    ...json,
    tokenTable: { property: tags.propertyName },
  }),
  html: StreamLanguage.define(html),
  xml: StreamLanguage.define(xml),
  css: StreamLanguage.define(css),
};
