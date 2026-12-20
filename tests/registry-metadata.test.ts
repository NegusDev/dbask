import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { name: string; mcpName?: string };
const server = JSON.parse(readFileSync(resolve(root, 'server.json'), 'utf8')) as {
  name: string;
  description: string;
  repository: { url: string };
  packages: Array<{
    registryType: string;
    identifier: string;
    transport: { type: string };
    packageArguments?: Array<{ value: string }>;
    environmentVariables?: Array<{ name: string }>;
  }>;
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

  it('lists the settings an MCP client user can set, including the whole access policy', () => {
    const names = server.packages[0]?.environmentVariables?.map((variable) => variable.name) ?? [];
    expect(names).toEqual(
      expect.arrayContaining([
        'DATABASE_URL',
        'DBASK_DENY',
        'DBASK_ALLOW',
        'DBASK_POLICY_FILE',
        'DBASK_MCP_CONTEXT',
        'DBASK_CONTEXT_FILE',
        'DBASK_AUDIT_LOG',
      ]),
    );
  });

  it('keeps the description within the registry limit of 100 characters', () => {
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect(server.description.length).toBeGreaterThan(0);
  });
});
