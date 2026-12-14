/**
 * Finds the first HTML comment terminator after an opening delimiter.
 *
 * HTML allows abrupt empty-comment closures and the incorrectly closed
 * end-bang form. An unterminated comment consumes the remaining input.
 *
 * @param {{text: string, startIndex: number}} options
 * @returns {number} Index immediately after the comment terminator or text end.
 */
function findHtmlCommentEnd({ text, startIndex }) {
  if (text[startIndex] === '>') {
    return startIndex + 1;
  }
  if (text[startIndex] === '-' && text[startIndex + 1] === '>') {
    return startIndex + 2;
  }

  const commentEnd = text.indexOf('-->', startIndex);
  const commentEndBang = text.indexOf('--!>', startIndex);

  if (commentEnd === -1) {
    return commentEndBang === -1 ? text.length : commentEndBang + 4;
  }
  if (commentEndBang === -1) {
    return commentEnd + 3;
  }
  return Math.min(commentEnd + 3, commentEndBang + 4);
}

/**
 * Removes HTML comments while preserving text outside their token boundaries.
 *
 * @param {string} text
 * @returns {string}
 */
export function removeHtmlComments(text) {
  let output = '';
  let cursor = 0;

  while (cursor < text.length) {
    const commentStart = text.indexOf('<!--', cursor);
    if (commentStart === -1) {
      return output + text.slice(cursor);
    }

    output += text.slice(cursor, commentStart);
    cursor = findHtmlCommentEnd({
      text,
      startIndex: commentStart + 4,
    });
  }

  return output;
}

/**
 * Separates comment openers recreated by subsequent text-normalization steps.
 *
 * @param {string} text
 * @returns {string}
 */
export function breakHtmlCommentOpeners(text) {
  const commentStart = '<!--';
  let output = '';
  let cursor = 0;

  while (cursor < text.length) {
    const commentIndex = text.indexOf(commentStart, cursor);
    if (commentIndex === -1) {
      return output + text.slice(cursor);
    }

    output += `${text.slice(cursor, commentIndex)}<! --`;
    cursor = commentIndex + commentStart.length;
  }

  return output;
}
