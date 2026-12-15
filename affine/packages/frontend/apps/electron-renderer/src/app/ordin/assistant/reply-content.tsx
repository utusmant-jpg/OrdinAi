import { Lexer, type MarkedToken, type Token } from 'marked';
import { Fragment, memo, type ReactNode } from 'react';

import { CitationText } from './citation-view';

// Use the built-in Markdown grammar without plugins. Rendering the tokens as
// React nodes keeps model-produced HTML inert and images off the network.
function renderTokens(tokens: Token[]): ReactNode {
  return tokens.map((token, index) => (
    <Fragment key={index}>{renderToken(token as MarkedToken)}</Fragment>
  ));
}

function renderToken(token: MarkedToken): ReactNode {
  switch (token.type) {
    case 'paragraph':
      return <p>{renderTokens(token.tokens)}</p>;
    case 'heading': {
      const Heading = token.depth < 3 ? 'h3' : 'h4';
      return <Heading>{renderTokens(token.tokens)}</Heading>;
    }
    case 'list':
      return token.ordered ? (
        <ol start={token.start || 1}>{renderTokens(token.items)}</ol>
      ) : (
        <ul>{renderTokens(token.items)}</ul>
      );
    case 'list_item':
      return (
        <li>
          {token.task && (token.checked ? '☑ ' : '☐ ')}
          {renderTokens(token.tokens)}
        </li>
      );
    case 'blockquote':
      return <blockquote>{renderTokens(token.tokens)}</blockquote>;
    case 'table':
      return (
        <div
          className="ordin-reply-table"
          role="region"
          aria-label="Answer table"
          tabIndex={0}
        >
          <table>
            <thead>
              <tr>
                {token.header.map((cell, i) => (
                  <th key={i} scope="col">
                    {renderTokens(cell.tokens)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {token.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>{renderTokens(cell.tokens)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'strong':
      return <strong>{renderTokens(token.tokens)}</strong>;
    case 'em':
      return <em>{renderTokens(token.tokens)}</em>;
    case 'del':
      return <del>{renderTokens(token.tokens)}</del>;
    case 'code':
      return (
        <pre>
          <code>{token.text}</code>
        </pre>
      );
    case 'codespan':
      return <code>{token.text}</code>;
    case 'br':
      return <br />;
    case 'hr':
      return <hr />;
    case 'text':
      return token.tokens ? (
        renderTokens(token.tokens)
      ) : (
        <CitationText text={token.text} />
      );
    case 'escape':
    case 'html':
    case 'image':
      return token.text;
    case 'link':
      return (
        <>
          {renderTokens(token.tokens)}
          {token.text !== token.href && /^https?:\/\//i.test(token.href)
            ? ` (${token.href})`
            : ''}
        </>
      );
    case 'space':
    case 'def':
      return null;
  }
}

export const ReplyContent = memo(function ReplyContent({
  text,
}: {
  text: string;
}) {
  return (
    <div className="ordin-reply">
      {renderTokens(Lexer.lex(text, { gfm: true }))}
    </div>
  );
});
