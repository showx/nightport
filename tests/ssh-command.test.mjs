import assert from 'node:assert/strict';
import test from 'node:test';
import { parseSshCommand } from '../src/ssh-command.ts';

test('从 SSH 命令或单个地址提取连接字段', () => {
  const base = { username: 'dev.ops', address: 'build-1.example', port: 22 };
  assert.deepEqual(parseSshCommand('  ssh  dev.ops@build-1.example  '), base);
  assert.deepEqual(parseSshCommand('dev.ops@build-1.example'), base);
  for (const input of [
    'ssh -p 2222 dev.ops@build-1.example', 'ssh -p2222 dev.ops@build-1.example',
    'ssh dev.ops@build-1.example -p 2222', 'ssh dev.ops@build-1.example -p2222',
    'dev.ops@build-1.example:2222',
  ]) {
    assert.deepEqual(parseSshCommand(input), { ...base, port: 2222 });
  }
  assert.deepEqual(parseSshCommand('运维@192.0.2.1:65535'), { username: '运维', address: '192.0.2.1', port: 65535 });
});

test('解析带方括号的 IPv6，保留网络接口并去掉方括号', () => {
  assert.deepEqual(parseSshCommand('ssh -p 1 user@[2001:db8::1]'), { username: 'user', address: '2001:db8::1', port: 1 });
  assert.deepEqual(parseSshCommand('user@[fe80::1%en0]:2222'), { username: 'user', address: 'fe80::1%en0', port: 2222 });
});

test('拒绝不完整、冲突或越界的连接字段', () => {
  for (const input of [
    '', 'ssh', 'ssh user', 'ssh @host', 'user@', '-v@host', 'u@@host', 'user@a..b', 'u@-s',
    'u@[host]', 'u@[:::1]', 'u@[fe80::1%]', 'u@::1', 'u@' + 'a'.repeat(64),
    '界'.repeat(86) + '@host', 'ssh -p 22 u@host:22', 'ssh -p22 u@host -p23',
    'ssh -p 0 u@host', 'ssh u@host -p -1', 'u@host:65536', 'u@host:22.2', 'u@host:2e2',
  ]) assert.throws(() => parseSshCommand(input), Error, input);
});

test('拒绝凭据、其他参数、远程命令和控制字符，错误消息中不回显输入', () => {
  for (const input of [
    'ssh user:secret@host', 'ssh://user:secret@host', 'ssh -i secret user@host',
    'ssh -oProxyCommand=secret u@host', 'ssh u@host secret', 'ssh "secret"@host',
    'ssh $secret@host', 'ssh u@host;secret', 'ssh u@$(secret)', 'ssh u@host\nsecret',
    'ssh u@secret\r', 'ssh\tu@secret', 'u@secret\0', 'u@secret\u202e',
  ]) assert.throws(() => parseSshCommand(input), e => e instanceof Error && !e.message.includes('secret'));
});
