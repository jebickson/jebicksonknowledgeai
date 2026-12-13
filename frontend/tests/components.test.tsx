import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "../components/ui/markdown.js";

test("Markdown renders semantic formatting, code and tables", () => {
  const html = renderToStaticMarkup(<Markdown>{"## Source\n\n**Strong** and `code`.\n\n| Name | Count |\n| --- | --- |\n| Items | 5 |"}</Markdown>);
  assert.match(html, /<h3>Source<\/h3>/);
  assert.match(html, /<strong>Strong<\/strong>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<table>/);
});

test("Markdown treats HTML as text and blocks external images or unsafe links", () => {
  const html = renderToStaticMarkup(<Markdown>{"<script>alert(1)</script>\n\n[Click me](javascript:alert(1)) ![Image](https://example.com/a.jpg) [Source](https://example.com)"}</Markdown>);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script|<img|href="javascript:/i);
  assert.match(html, /href="https:\/\/example.com\//);
});
