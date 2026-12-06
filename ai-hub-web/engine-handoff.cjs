'use strict';

const HANDOFF_BLOCK_RE = /<cross-engine-handoff\b[^>]*>[\s\S]*?<\/cross-engine-handoff>\s*/gi;

function stripCrossEngineHandoff(text) {
  return String(text || '').replace(HANDOFF_BLOCK_RE, '').trim();
}

function isCrossFamilySwitch({ resume, sessionId, requestedEngineId, isOpencodeSessionId }) {
  if (!resume || !sessionId || !requestedEngineId) return false;
  const sourceIsOpencode = typeof isOpencodeSessionId === 'function'
    ? !!isOpencodeSessionId(sessionId)
    : /^ses_[A-Za-z0-9_-]+$/.test(String(sessionId).trim());
  const targetIsOpencode = requestedEngineId === 'opencode-server';
  return sourceIsOpencode !== targetIsOpencode;
}

function truncateMiddle(text, maxChars) {
  const s = String(text || '').trim();
  if (!maxChars || s.length <= maxChars) return s;
  const headLen = Math.floor(maxChars * 0.65);
  const tailLen = Math.max(0, maxChars - headLen - 24);
  return `${s.slice(0, headLen).trimEnd()}\n...[trimmed ${s.length - headLen - tailLen} chars]...\n${s.slice(s.length - tailLen).trimStart()}`;
}

function extractMessageSummary(msg, maxMessageChars) {
  if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) return '';
  const parts = Array.isArray(msg.content) ? msg.content : [];
  const textChunks = [];
  const toolNames = [];

  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' && typeof part.text === 'string') {
      const cleaned = stripCrossEngineHandoff(part.text);
      if (cleaned) textChunks.push(cleaned);
    } else if (part.type === 'toolRequest') {
      const name = part.toolCall?.value?.name || part.name || '';
      if (name && toolNames.length < 8) toolNames.push(String(name));
    }
  }

  let body = textChunks.join('\n').trim();
  if (toolNames.length > 0) {
    const toolTag = `[Tools used: ${Array.from(new Set(toolNames)).join(', ')}]`;
    body = body ? `${body}\n${toolTag}` : toolTag;
  }
  if (!body) return '';
  return truncateMiddle(body, maxMessageChars);
}

function buildCrossEngineHandoffContext({
  sourceSessionId = '',
  fromFamily = 'goose',
  toEngineId = 'opencode-server',
  detail = null,
  maxTotalChars = 14000,
  maxMessageChars = 1800
} = {}) {
  const conversation = Array.isArray(detail?.conversation) ? detail.conversation : [];
  const entries = [];
  for (const msg of conversation) {
    const summary = extractMessageSummary(msg, maxMessageChars);
    if (!summary) continue;
    entries.push({
      role: msg.role === 'user' ? 'User' : 'Assistant',
      text: summary
    });
  }
  if (entries.length === 0) return '';

  const formatted = entries.map(e => `[${e.role}]: ${e.text}`);
  let selected = [];
  let usedChars = 0;

  // Keep the most recent turns within budget
  for (let i = formatted.length - 1; i >= 0; i--) {
    const line = formatted[i];
    if (selected.length > 0 && usedChars + line.length + 2 > maxTotalChars) break;
    if (selected.length === 0 && line.length > maxTotalChars) {
      selected.unshift(truncateMiddle(line, maxTotalChars));
      usedChars = selected[0].length;
      break;
    }
    selected.unshift(line);
    usedChars += line.length + 2;
  }

  // If earlier turns were omitted, include a compact anchor of the initial user request
  const omittedCount = formatted.length - selected.length;
  if (omittedCount > 0) {
    const firstUser = entries.find(e => e.role === 'User');
    const anchor = firstUser
      ? `[Initial User Request]: ${truncateMiddle(firstUser.text, 500)}\n(... ${omittedCount} earlier turns omitted ...)`
      : `(... ${omittedCount} earlier turns omitted ...)`;
    selected.unshift(anchor);
  }

  const safeFrom = String(fromFamily || 'goose').replace(/[^a-z0-9_-]/gi, '');
  const safeTo = String(toEngineId || 'opencode-server').replace(/[^a-z0-9_-]/gi, '');
  const safeSid = String(sourceSessionId || '').replace(/["<>\r\n]/g, '');

  return [
    `<cross-engine-handoff from="${safeFrom}" to="${safeTo}" previous_session="${safeSid}">`,
    'The user switched agent engines mid-conversation. Continue seamlessly from this prior conversation context without repeating previous answers unless asked:',
    '',
    selected.join('\n\n'),
    '</cross-engine-handoff>'
  ].join('\n');
}

module.exports = {
  HANDOFF_BLOCK_RE,
  stripCrossEngineHandoff,
  isCrossFamilySwitch,
  buildCrossEngineHandoffContext
};
