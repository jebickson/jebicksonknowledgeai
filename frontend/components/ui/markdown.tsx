import { Lexer, type Token, type Tokens } from "marked";
import { Fragment, type ReactNode } from "react";

function safeLink(href: string) {
  try {
    const url = new URL(href);
    return ["https:", "http:", "mailto:"].includes(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function inline(tokens: Token[]): ReactNode {
  return tokens.map((token, index) => {
    switch (token.type) {
      case "strong":
      case "em":
      case "del": {
        const Tag = token.type as "strong" | "em" | "del";
        return <Tag key={index}>{inline((token as Tokens.Strong).tokens)}</Tag>;
      }
      case "link": {
        const link = token as Tokens.Link;
        const url = safeLink(link.href);
        return url ? <a key={index} href={url} rel="noreferrer noopener">{inline(link.tokens)}</a> :
          <Fragment key={index}>{inline(link.tokens)}</Fragment>;
      }
      case "codespan": return <code key={index}>{(token as Tokens.Codespan).text}</code>;
      case "br": return <br key={index}/>;
      case "image": return <Fragment key={index}>{(token as Tokens.Image).text}</Fragment>;
      default: return <Fragment key={index}>{(token as Tokens.Text).text ?? token.raw}</Fragment>;
    }
  });
}

function blocks(tokens: Token[]): ReactNode {
  return tokens.map((token, index) => {
    switch (token.type) {
      case "heading": {
        const heading = token as Tokens.Heading;
        const levels = ["h2", "h3", "h4", "h5", "h6", "h6"] as const;
        const Tag = levels[heading.depth - 1];
        return <Tag key={index}>{inline(heading.tokens)}</Tag>;
      }
      case "paragraph": return <p key={index}>{inline((token as Tokens.Paragraph).tokens)}</p>;
      case "code": return <pre key={index}><code>{(token as Tokens.Code).text}</code></pre>;
      case "blockquote": return <blockquote key={index}>{blocks((token as Tokens.Blockquote).tokens)}</blockquote>;
      case "hr": return <hr key={index}/>;
      case "list": {
        const list = token as Tokens.List;
        const Tag = list.ordered ? "ol" : "ul";
        return <Tag key={index} start={list.ordered && typeof list.start === "number" ? list.start : undefined}>
          {list.items.map((item, itemIndex) => <li key={itemIndex}>{blocks(item.tokens)}</li>)}
        </Tag>;
      }
      case "table": {
        const table = token as Tokens.Table;
        return <div key={index} className="table-scroll"><table><thead><tr>{table.header.map((cell, cellIndex) =>
          <th key={cellIndex} scope="col">{inline(cell.tokens)}</th>)}</tr></thead><tbody>{table.rows.map((row, rowIndex) =>
          <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{inline(cell.tokens)}</td>)}</tr>)}</tbody></table></div>;
      }
      case "space": return null;
      case "text": {
        const text = token as Tokens.Text;
        return <Fragment key={index}>{text.tokens ? inline(text.tokens) : text.text}</Fragment>;
      }
      default: return <p key={index}>{token.raw}</p>;
    }
  });
}

export default function Markdown({ children }: { children: string }) {
  return blocks(Lexer.lex(children, { gfm: true }));
}
