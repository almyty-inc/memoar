import { describe, expect, it } from 'vitest';
import { WIKI_PREFIX, isRelativeFileLink, memoryTypeOf, parseFrontmatter, parseIndex, resolveRelative, rewriteWikiLinks } from './memory-markdown';

describe('memory file structure', () => {
  it('reads flat and nested frontmatter and keeps the body apart', () => {
    const { fields, body } = parseFrontmatter('---\nname: Small files\ndescription: "Keep files short"\nmetadata:\n  type: feedback\n---\n# Rule\nBody text.\n');
    expect(fields).toEqual({ name: 'Small files', description: 'Keep files short', 'metadata.type': 'feedback' });
    expect(memoryTypeOf(fields)).toBe('feedback');
    expect(body).toBe('# Rule\nBody text.\n');
  });

  it('prefers a top-level type and leaves a file without frontmatter whole', () => {
    expect(memoryTypeOf(parseFrontmatter('---\ntype: project\nmetadata:\n  type: user\n---\n').fields)).toBe('project');
    expect(parseFrontmatter('# Just markdown')).toEqual({ fields: {}, body: '# Just markdown' });
  });

  it('reads the index lines a MEMORY.md is made of', () => {
    const entries = parseIndex('# Index\n- [Small files](feedback_small.md) — keep files short\n- [State](project_state.md) - build state\nnot a link line\n');
    expect(entries).toEqual([
      { title: 'Small files', target: 'feedback_small.md', hook: 'keep files short' },
      { title: 'State', target: 'project_state.md', hook: 'build state' },
    ]);
  });

  it('turns [[name]] into a link the renderer resolves, outside code only', () => {
    expect(rewriteWikiLinks('See [[project-state]].')).toBe(`See [project-state](${WIKI_PREFIX}project-state).`);
    expect(rewriteWikiLinks('`[[kept]]` and [[a|label]]')).toBe(`\`[[kept]]\` and [label](${WIKI_PREFIX}a)`);
  });

  it('tells a sibling file link from a web link and resolves it', () => {
    expect(isRelativeFileLink('feedback_small.md')).toBe(true);
    expect(isRelativeFileLink('./notes/a.md#top')).toBe(true);
    expect(isRelativeFileLink('https://example.invalid/a.md')).toBe(false);
    expect(isRelativeFileLink('#heading')).toBe(false);
    expect(resolveRelative('/home/someone/.claude/projects/-work-demo/memory', './feedback_small.md'))
      .toBe('/home/someone/.claude/projects/-work-demo/memory/feedback_small.md');
    expect(resolveRelative('/work/demo/docs', '../AGENTS.md')).toBe('/work/demo/AGENTS.md');
  });
});
