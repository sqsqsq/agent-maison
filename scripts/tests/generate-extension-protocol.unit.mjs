import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import { protocolFile, regenerateExtensionProtocol } from '../generate-extension-protocol.mjs';

test('发布件 Extension 接入协议的宿主字段、插件字段和时点表跟随 schema', () => {
  const markdown = fs.readFileSync(protocolFile, 'utf8');
  assert.equal(regenerateExtensionProtocol(markdown), markdown, '运行 node scripts/generate-extension-protocol.mjs 刷新生成区段');
  assert.match(markdown, /\x60provides\.skills\x60 \|[^\n]*Skill ID 到本包入口路径的映射/);
  assert.match(markdown, /\x60provides\.skills\.<Skill ID>\x60 \|[^\n]*插件根相对路径/);
  assert.match(markdown, /\x60bindings\.<绑定ID>\.validation_inputs\x60 \|[^\n]*check 可选[^\n]*普通文件和摘要/);
  assert.match(markdown, /\x60bindings\.<绑定ID>\.publication_before_construction\x60 \|[^\n]*author 可选[^\n]*同版独审/);
  assert.match(markdown, /\x60request\.delivery@1\x60 \|[^\n]*项目，省略 \x60phase\x60[^\n]*check 在收件后检查当前成果[^\n]*\x60hook_script\x60/);
});

test('Extension 协议正文包含随包 design-notes 完整示例', () => {
  const markdown = fs.readFileSync(protocolFile, 'utf8');
  const sample = new URL('../operations/samples/design-notes/', protocolFile);
  for (const [name, syntax] of [
    ['manifest.yaml', 'yaml'],
    ['knowledge/design-notes/guide.md', 'markdown'],
    ['skills/design-notes/SKILL.md', 'markdown'],
  ]) {
    const source = fs.readFileSync(new URL(name, sample), 'utf8').trimEnd();
    assert.ok(markdown.includes(`\n\x60${name}\x60\n\n\x60\x60\x60${syntax}\n${source}\n\x60\x60\x60\n`), name);
  }
});
