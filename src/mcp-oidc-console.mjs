import { renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { clearLine, createInterface, cursorTo } from 'node:readline';
import { randomUUID } from 'node:crypto';

export function createRunStatus(path) {
  let current = {};
  return (fields) => {
    if (!path) return;
    current = { ...current, ...fields };
    const temporary = path + '.' + randomUUID() + '.next';
    try {
      writeFileSync(temporary, JSON.stringify(current), { flag: 'wx' });
      renameSync(temporary, path);
    } finally {
      try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  };
}

export function createOperatorConsole(input, output, onClose) {
  const terminal = createInterface({ input, output, terminal: true });
  const messages = [];
  let pending;
  let closed = false;

  function flush() {
    if (!messages.length) return;
    clearLine(output, 0);
    cursorTo(output, 0);
    output.write(messages.splice(0).join('\n') + '\n');
  }

  terminal.on('line', (line) => {
    flush();
    const done = pending;
    pending = undefined;
    done?.(line.trim());
  });
  terminal.once('close', () => {
    closed = true;
    pending?.('quit');
    onClose();
  });
  return {
    next(prompt) {
      if (closed) return Promise.resolve('quit');
      flush();
      return new Promise((resolve) => {
        pending = resolve;
        terminal.setPrompt(prompt);
        terminal.prompt();
      });
    },
    notify(message) {
      if (closed) return;
      messages.push(message);
      // A line in progress stays untouched, including wrapped pastes.
      if (!terminal.line && pending) {
        flush();
        terminal.prompt(true);
      }
    },
    close() { terminal.close(); },
  };
}

export function approvalFeedback(command, approve) {
  const receipt = command.match(/^approve ([a-f0-9]{16})$/)?.[1];
  if (!receipt) return '请输入 approve <16 位编号>，或输入 quit 结束。';
  return {
    approved: '已确认一次。回到原授权页点击「检查确认结果」。',
    duplicate: '这个编号已确认。回到原授权页点击「检查确认结果」，无需再次输入。',
    unknown: '没有匹配的编号。请核对当前授权页上的编号。',
    expired: '这个编号已过期。请回到 Gemini 重新发起连接，再输入新编号。',
    closed: '联调窗口已关闭。准备好后再启动新的联调。',
  }[approve(receipt)];
}
