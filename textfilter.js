// Strips Chinese/Japanese/Korean characters out of prose as the answer streams,
// while leaving code alone. Code is the one place those characters are legitimate
// (a variable name, a string, a quoted term), so fenced blocks and inline spans
// pass through untouched.
//
// Streaming makes this fiddly in one place: a ``` fence or a `span` can be split
// across two chunks. So a trailing run of one or two backticks is held back until
// the next chunk arrives, and then read together with it.
const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff01-\uff60]/;

function makeScriptFilter() {
  let inFence = false;
  let inInline = false;
  let hold = '';
  let pendingSpace = false;

  function prose(ch) {
    if (!CJK.test(ch)) {
      if (ch === ' ') {
        if (pendingSpace) return '';
        pendingSpace = true;
        return ' ';
      }
      pendingSpace = false;
      return ch;
    }
    // A dropped character leaves a single space behind, never a run of them.
    if (pendingSpace) return '';
    pendingSpace = true;
    return ' ';
  }

  function push(chunk) {
    let buf = hold + String(chunk == null ? '' : chunk);
    hold = '';
    const tail = buf.match(/`+$/);
    if (tail && tail[0].length < 3) {
      hold = tail[0];
      buf = buf.slice(0, buf.length - tail[0].length);
    }
    let out = '';
    let i = 0;
    while (i < buf.length) {
      const ch = buf[i];
      if (ch === '`') {
        let n = 0;
        while (i + n < buf.length && buf[i + n] === '`') n += 1;
        out += buf.substr(i, n);
        pendingSpace = false;
        if (n >= 3) {
          inFence = !inFence;
          inInline = false;
        } else {
          inInline = !inInline;
        }
        i += n;
        continue;
      }
      if (inFence || inInline) {
        pendingSpace = false;
        out += ch;
      } else {
        out += prose(ch);
      }
      i += 1;
    }
    return out;
  }

  function end() {
    const rest = hold;
    hold = '';
    return rest;
  }

  return { push: push, end: end };
}

module.exports = { makeScriptFilter: makeScriptFilter };
