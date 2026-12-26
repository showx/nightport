const syntaxHelp = '请输入 ssh 用户名@主机地址，可用 -p 指定端口。';

function parseAddress(value: string): string {
  if (value.startsWith('[')) {
    const address = value.slice(1, -1);
    const ipv6 = /^([a-fA-F0-9:.]+)(?:%[\w.-]{1,64})?$/.exec(address);
    if (ipv6) {
      try {
        // Validate only the literal. Keep the spelling and optional interface for SSH.
        new URL(`http://[${ipv6[1]}]/`);
        return address;
      } catch { /* Invalid IPv6 literal. */ }
    }
    throw new Error('请检查方括号中的 IPv6 地址。');
  }
  const dns = value.replace(/\.$/, '');
  if (dns.length > 253 || dns.split('.').some(part =>
    !/^[\w-]{1,63}$/.test(part) || part.startsWith('-') || part.endsWith('-'))) {
    throw new Error('请检查主机地址，IPv6 地址请用方括号括起。');
  }
  return value;
}

// Import only the three connection fields. Never evaluate shell expressions or options.
export function parseSshCommand(text: string): { address: string; username: string; port: number } {
  if (text.length > 1024 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(text)) throw new Error(syntaxHelp);
  const input = text.trim();
  const command = /^ssh +(?:-p *(\d+) +)?(\S+)(?: +-p *(\d+))?$/.exec(input);
  const target = command?.[2] ?? input;
  const match = /^([\p{L}\p{N}._-]+)@(\[[^\]]+\]|[^@:\s\[\]]+)(?::(\d+))?$/u.exec(target);
  if (!match) throw new Error(syntaxHelp);
  const [, username, host, inlinePort] = match;
  if (username.startsWith('-') || new TextEncoder().encode(username).length > 255) {
    throw new Error('请输入有效的 SSH 登录用户名。');
  }
  const ports = [command?.[1], command?.[3], inlinePort].filter(Boolean);
  if (ports.length > 1) throw new Error('请只指定一次端口。');
  const port = Number(ports[0] ?? 22);
  if (port < 1 || port > 65535) throw new Error('端口范围为 1–65535。');
  return { address: parseAddress(host), username, port };
}
