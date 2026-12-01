import { describe, expect, it } from 'vitest';
import { formatHelp, resolveConfig } from '../../server/config.js';

describe('resolveConfig', () => {
  it('defaults to http when TTY and stdio when piped', () => {
    const ttyCfg = resolveConfig([], {}, true);
    expect(ttyCfg.mode).toBe('http');
    expect(ttyCfg.port).toBe(3333);
    expect(ttyCfg.host).toBe('localhost');
    expect(ttyCfg.stdioUser).toBe('default');
    expect(ttyCfg.mcpHost).toBe('http://localhost:3333');
    expect(ttyCfg.mcpHostConfigured).toBe(false);

    const pipedCfg = resolveConfig([], {}, false);
    expect(pipedCfg.mode).toBe('stdio');
  });

  it('resolves mode precedence: flag > MCP_TRANSPORT > MCP_TRANSPORT_MODE > TTY', () => {
    expect(resolveConfig(['--stdio'], { MCP_TRANSPORT: 'http' }, true).mode).toBe('stdio');
    expect(resolveConfig(['--http'], { MCP_TRANSPORT: 'stdio' }, false).mode).toBe('http');
    expect(resolveConfig([], { MCP_TRANSPORT: 'http', MCP_TRANSPORT_MODE: 'stdio' }, false).mode).toBe('http');
    expect(resolveConfig([], { MCP_TRANSPORT_MODE: 'streaming' }, false).mode).toBe('http');
    expect(resolveConfig([], { MCP_TRANSPORT_MODE: 'stdio' }, true).mode).toBe('stdio');
  });

  it('supports deprecated -s and --streaming aliases', () => {
    const s = resolveConfig(['-s'], {}, false);
    expect(s.mode).toBe('http');
    expect(s.deprecatedStreamingFlag).toBe(true);

    const streaming = resolveConfig(['--streaming'], {}, false);
    expect(streaming.mode).toBe('http');
    expect(streaming.deprecatedStreamingFlag).toBe(true);
  });

  it('parses port via -p, --port, --port=, positional, and PORT env', () => {
    expect(resolveConfig(['-p', '4000'], {}, true).port).toBe(4000);
    expect(resolveConfig(['--port', '4001'], {}, true).port).toBe(4001);
    expect(resolveConfig(['--port=4002'], {}, true).port).toBe(4002);
    expect(resolveConfig(['9999'], {}, true).port).toBe(9999);
    expect(resolveConfig([], { PORT: '8080' }, true).port).toBe(8080);
    // Flag takes precedence over positional and env
    expect(resolveConfig(['--port', '4100', '9999'], { PORT: '8080' }, true).port).toBe(4100);
  });

  it('parses host, user, MCP_HOST, ALLOWED_HOSTS, ALLOWED_ORIGINS, MCP_WEBCAM_LOG', () => {
    const cfg = resolveConfig(
      ['--host', '0.0.0.0', '--user', 'alice!@#', '-p', '8080'],
      {
        MCP_HOST: 'https://webcam.example.com/',
        ALLOWED_HOSTS: 'a.example.com, b.example.com ',
        ALLOWED_ORIGINS: 'app.example.com,moz-extension://*',
        MCP_WEBCAM_LOG: 'debug',
      },
      true,
    );
    expect(cfg.host).toBe('0.0.0.0');
    expect(cfg.stdioUser).toBe('alice');
    expect(cfg.mcpHost).toBe('https://webcam.example.com');
    expect(cfg.mcpHostConfigured).toBe(true);
    expect(cfg.allowedHosts).toEqual(['a.example.com', 'b.example.com']);
    expect(cfg.allowedOrigins).toEqual(['app.example.com', 'moz-extension://*']);
    expect(cfg.logLevel).toBe('debug');
  });

  it('maps 0.0.0.0 bind to localhost in default mcpHost', () => {
    const cfg = resolveConfig([], { BIND_HOST: '0.0.0.0', PORT: '4444' }, true);
    expect(cfg.host).toBe('0.0.0.0');
    expect(cfg.mcpHost).toBe('http://localhost:4444');
    expect(cfg.mcpHostConfigured).toBe(false);
  });

  it('recognizes -h/--help and -v/--version', () => {
    expect(resolveConfig(['-h'], {}, true).help).toBe(true);
    expect(resolveConfig(['--version'], {}, true).version).toBe(true);
    expect(formatHelp('0.3.0')).toContain('mcp-webcam v0.3.0');
  });

  it('rejects invalid ports and unknown flags', () => {
    expect(() => resolveConfig(['--port', '0'], {}, true)).toThrow();
    expect(() => resolveConfig(['--port', '70000'], {}, true)).toThrow();
    expect(() => resolveConfig(['--port', 'abc'], {}, true)).toThrow();
    expect(() => resolveConfig(['--bogus'], {}, true)).toThrow();
    expect(() => resolveConfig([], { MCP_TRANSPORT_MODE: 'invalid' }, true)).toThrow();
  });
});
