/**
 * Mask JavaScript comments, strings, template text, and regular-expression
 * literals while preserving code in template interpolations and line numbers.
 *
 * @param {string} source
 * @returns {string}
 */
const REGEX_PREFIX_TOKENS = new Set([
  '=', '(', '[', '{', ',', ':', ';', '!', '?', '&&', '||', '??',
  'return', 'throw', 'case', '=>',
])
const TWO_CHARACTER_TOKENS = new Set(['=>', '&&', '||', '??'])

function blankJavaScriptSource({ output, start, end }) {
  for (let index = start; index < end; index += 1) {
    if (output[index] !== '\n' && output[index] !== '\r') {output[index] = ' '}
  }
}

function skipQuotedJavaScript({ source, output, startIndex, quote }) {
  let index = startIndex + 1
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2
      continue
    }
    if (source[index] === quote) {
      index += 1
      break
    }
    index += 1
  }
  blankJavaScriptSource({
    output,
    start: startIndex,
    end: index,
  })
  return index
}

function skipRegexJavaScript({ source, output, startIndex }) {
  let index = startIndex + 1
  let inCharacterClass = false
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2
      continue
    }
    if (source[index] === '[') {inCharacterClass = true}
    else if (source[index] === ']') {inCharacterClass = false}
    else if (source[index] === '/' && !inCharacterClass) {
      index += 1
      while (/[a-z]/i.test(source[index] ?? '')) {index += 1}
      break
    } else if (source[index] === '\n') {
      break
    }
    index += 1
  }
  blankJavaScriptSource({
    output,
    start: startIndex,
    end: index,
  })
  return index
}

function skipLineComment({ source, output, startIndex }) {
  let index = startIndex
  while (index < source.length && source[index] !== '\n') {index += 1}
  blankJavaScriptSource({
    output,
    start: startIndex,
    end: index,
  })
  return index
}

function skipBlockComment({ source, output, startIndex }) {
  let index = startIndex + 2
  while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
    index += 1
  }
  index = Math.min(source.length, index + 2)
  blankJavaScriptSource({
    output,
    start: startIndex,
    end: index,
  })
  return index
}

function scanJavaScriptTemplate({ source, output, startIndex }) {
  let index = startIndex
  let segmentStart = index - 1
  blankJavaScriptSource({
    output,
    start: segmentStart,
    end: index,
  })
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2
      continue
    }
    if (source[index] === String.fromCharCode(96)) {
      blankJavaScriptSource({
        output,
        start: segmentStart,
        end: index + 1,
      })
      return index + 1
    }
    if (source[index] === '$' && source[index + 1] === '{') {
      blankJavaScriptSource({
        output,
        start: segmentStart,
        end: index + 2,
      })
      index = scanJavaScriptCode({
        source,
        output,
        startIndex: index + 2,
        stopAtTemplateBrace: true,
      })
      segmentStart = index
      continue
    }
    index += 1
  }
  blankJavaScriptSource({
    output,
    start: segmentStart,
    end: index,
  })
  return index
}

function readJavaScriptIdentifier({ source, startIndex }) {
  let index = startIndex + 1
  while (/[A-Za-z0-9_$]/.test(source[index] ?? '')) {index += 1}
  return {
    token: source.slice(startIndex, index),
    nextIndex: index,
  }
}

function isRegexStart({ character, previousToken }) {
  return character === '/' && (
    previousToken === '' || REGEX_PREFIX_TOKENS.has(previousToken)
  )
}

function scanJavaScriptLiteral({ source, output, index, character }) {
  if (character === "'" || character === '"') {
    return {
      nextIndex: skipQuotedJavaScript({
        source,
        output,
        startIndex: index,
        quote: character,
      }),
      previousToken: 'value',
    };
  }
  if (character === String.fromCharCode(96)) {
    return {
      nextIndex: scanJavaScriptTemplate({
        source,
        output,
        startIndex: index + 1,
      }),
      previousToken: 'value',
    };
  }
  return null;
}

function scanJavaScriptCommentOrRegex({ source, output, index, character, next, previousToken }) {
  if (character === '/' && next === '/') {
    return {
      nextIndex: skipLineComment({
        source,
        output,
        startIndex: index,
      }),
    };
  }
  if (character === '/' && next === '*') {
    return {
      nextIndex: skipBlockComment({
        source,
        output,
        startIndex: index,
      }),
    };
  }
  if (isRegexStart({
    character,
    previousToken,
  })) {
    return {
      nextIndex: skipRegexJavaScript({
        source,
        output,
        startIndex: index,
      }),
      previousToken: 'value',
    };
  }
  return null;
}

function scanJavaScriptNonCodeToken(args) {
  return scanJavaScriptLiteral(args) ?? scanJavaScriptCommentOrRegex(args);
}

function nextTemplateBraceDepth({ character, nestedBraces }) {
  if (character === '{') { return nestedBraces + 1; }
  if (character === '}') { return nestedBraces - 1; }
  return nestedBraces;
}

function handleTemplateExpressionBrace({ output, index, nestedBraces, stopAtTemplateBrace, character }) {
  if (!stopAtTemplateBrace) {
    return {
      nextIndex: index,
      nestedBraces,
      closed: false,
    };
  }
  if (character === '}' && nestedBraces === 0) {
    blankJavaScriptSource({
      output,
      start: index,
      end: index + 1,
    });
    return {
      nextIndex: index + 1,
      nestedBraces,
      closed: true,
    };
  }
  return {
    nextIndex: index,
    nestedBraces: nextTemplateBraceDepth({
      character,
      nestedBraces,
    }),
    closed: false,
  };
}

function scanJavaScriptCode({ source, output, startIndex, stopAtTemplateBrace = false }) {
  let index = startIndex;
  let nestedBraces = 0;
  let previousToken = '';

  while (index < source.length) {
    const character = source[index];
    const brace = handleTemplateExpressionBrace({
      output,
      index,
      nestedBraces,
      stopAtTemplateBrace,
      character,
    });
    if (brace.closed) { return brace.nextIndex; }
    const { nestedBraces: nextNestedBraces } = brace;
    nestedBraces = nextNestedBraces;

    const nonCodeToken = scanJavaScriptNonCodeToken({
      source,
      output,
      index,
      character,
      next: source[index + 1],
      previousToken,
    });
    if (nonCodeToken) {
      index = nonCodeToken.nextIndex;
      previousToken = nonCodeToken.previousToken ?? previousToken;
      continue;
    }

    const pair = source.slice(index, index + 2);
    if (TWO_CHARACTER_TOKENS.has(pair)) {
      previousToken = pair;
      index += 2;
      continue;
    }
    if (/[A-Za-z_$]/.test(character)) {
      const identifier = readJavaScriptIdentifier({
        source,
        startIndex: index,
      });
      previousToken = identifier.token;
      index = identifier.nextIndex;
      continue;
    }
    if (!/\s/.test(character)) { previousToken = character; }
    index += 1;
  }
  return index;
}

export function maskJavaScriptNonCode(source) {
  const output = source.split('')
  scanJavaScriptCode({
    source,
    output,
    startIndex: 0,
  })
  return output.join('')
}

