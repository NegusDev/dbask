import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { name: string; mcpName?: string };
const server = JSON.parse(readFileSync(resolve(root, 'server.json'), 'utf8')) as {
  name: string;
  repository: { url: string };
  packages: Array<{ registryType: string; identifier: string; transport: { type: string }; packageArguments?: Array<{ value: string }> }>;
};

// The MCP Registry checks that the published package names the same server as server.json.
describe('MCP Registry metadata', () => {
  it('uses one server name in package.json and server.json', () => {
    expect(pkg.mcpName).toBe(server.name);
    expect(server.name).toMatch(/^io\.github\.NegusDev\//);
  });

  it('points at the npm package and starts it with the mcp command over stdio', () => {
    const [entry] = server.packages;
    expect(entry?.registryType).toBe('npm');
    expect(entry?.identifier).toBe(pkg.name);
    expect(entry?.transport.type).toBe('stdio');
    expect(entry?.packageArguments?.[0]?.value).toBe('mcp');
  });

  it('keeps the repository URL in step with package.json', () => {
    expect(server.repository.url).toContain('github.com/NegusDev/dbask');
  });
});
