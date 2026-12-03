/**
 * skillFrontmatter.ts — Agent Skills Standard (`SKILL.md` YAML Frontmatter + Legacy `SKILL.xml` Parser/Serializer)
 *
 * Implements the open Agent Skills specification:
 *   - `SKILL.md` with YAML frontmatter (`name`, `description`, `license`, `compatibility`,
 *     `allowed-tools`, and `metadata: { title, category, icon, color }`) + Markdown instructions body
 *   - Full multi-line YAML scalar support (`>`, `|`, quoted strings)
 *   - Backward-compatible `SKILL.xml` parser and serializer
 */

export interface ParsedSkillDocument {
  id: string;
  name: string;
  title: string;
  description: string;
  category?: string;
  icon: string;
  color: string;
  license?: string;
  compatibility?: string;
  allowedTools?: string[];
  location: string;
  fullPath: string;
  scope: 'global' | 'project';
  body: string;
}

function unquoteYamlScalar(raw: string): string {
  const s = raw.trim();
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\n/g, '\n');
  }
  return s;
}

/**
 * Parses YAML frontmatter supporting single-line scalars, quoted strings, folded (`>`),
 * literal (`|`) block scalars, string lists, and nested `metadata:` key-value maps.
 */
export function parseYamlFrontmatterBlock(rawFrontmatter: string): Record<string, any> {
  const lines = rawFrontmatter.replace(/\r\n/g, '\n').split('\n');
  const out: Record<string, any> = {};
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) {
      i++;
      continue;
    }

    const topMatch = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!topMatch) {
      i++;
      continue;
    }

    const key = topMatch[1].trim();
    const rest = topMatch[2].trim();

    // Block scalar (`>` or `|`)
    if (rest === '>' || rest === '|-' || rest === '>-' || rest === '|') {
      const fold = rest.startsWith('>');
      const blockLines: string[] = [];
      i++;
      while (i < lines.length && (lines[i].startsWith('  ') || lines[i].startsWith('\t') || !lines[i].trim())) {
        blockLines.push(lines[i].replace(/^\s{2}|\t/, ''));
        i++;
      }
      out[key] = fold
        ? blockLines.map((l) => l.trim()).filter(Boolean).join(' ')
        : blockLines.join('\n').trim();
      continue;
    }

    // Nested map or array (empty rest)
    if (!rest) {
      i++;
      const subMap: Record<string, string> = {};
      const subList: string[] = [];
      while (i < lines.length && (lines[i].startsWith('  ') || lines[i].startsWith('\t'))) {
        const subTrimmed = lines[i].trim();
        if (subTrimmed.startsWith('- ')) {
          subList.push(unquoteYamlScalar(subTrimmed.slice(2)));
        } else {
          const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(subTrimmed);
          if (kv) {
            subMap[kv[1]] = unquoteYamlScalar(kv[2]);
          }
        }
        i++;
      }
      if (subList.length > 0) {
        out[key] = subList;
      } else if (Object.keys(subMap).length > 0) {
        out[key] = subMap;
      }
      continue;
    }

    out[key] = unquoteYamlScalar(rest);
    i++;
  }

  return out;
}

/**
 * Parses either Agent Skills standard `SKILL.md` (YAML frontmatter + Markdown) or legacy `SKILL.xml`.
 */
export function parseSkillDocument(
  content: string,
  fallbackName: string,
  location: string,
  fullPath: string,
  scope: 'global' | 'project'
): ParsedSkillDocument | null {
  if (!content || !content.trim()) return null;
  const trimmed = content.trimStart();

  // 1. Standard SKILL.md with YAML frontmatter (--- ... ---)
  if (trimmed.startsWith('---')) {
    const endMatch = /\r?\n---\s*(?:\r?\n|$)/.exec(trimmed.slice(3));
    if (endMatch && endMatch.index !== undefined) {
      const fmRaw = trimmed.slice(3, 3 + endMatch.index);
      const body = trimmed.slice(3 + endMatch.index + endMatch[0].length).trim();
      const fm = parseYamlFrontmatterBlock(fmRaw);
      const meta = fm.metadata && typeof fm.metadata === 'object' ? fm.metadata : {};

      const name = String(fm.name || fallbackName).trim().toLowerCase();
      const title = String(
        fm.title || meta.title || name.charAt(0).toUpperCase() + name.slice(1)
      ).trim();
      const description = String(fm.description || `${title} skill`).trim();
      const category = String(fm.category || meta.category || 'general').trim();
      const icon = String(fm.icon || meta.icon || 'smart_toy').trim();
      const color = String(fm.color || meta.color || '#a855f7').trim();
      const allowedRaw = fm['allowed-tools'] || fm.allowedTools;
      const allowedTools = Array.isArray(allowedRaw)
        ? allowedRaw.map(String)
        : typeof allowedRaw === 'string' && allowedRaw.trim()
          ? allowedRaw.split(/[\s,]+/).filter(Boolean)
          : undefined;

      return {
        id: `/skill:${name}`,
        name,
        title,
        description,
        category,
        icon,
        color,
        license: fm.license ? String(fm.license) : undefined,
        compatibility: fm.compatibility ? String(fm.compatibility) : undefined,
        allowedTools,
        location,
        fullPath,
        scope,
        body,
      };
    }
  }

  // 2. Legacy XML (<skill>...</skill>)
  if (content.includes('<skill') || content.includes('<title>') || content.includes('<description>')) {
    const titleMatch = content.match(/<title>([\s\S]*?)<\/title>/i);
    const descMatch = content.match(/<description>([\s\S]*?)<\/description>/i);
    const nameMatch =
      content.match(/<skill[^>]*\bname=["']([^"']+)["']/i) ||
      content.match(/<name>([\s\S]*?)<\/name>/i);
    const catMatch = content.match(/<category>([\s\S]*?)<\/category>/i);
    const iconMatch = content.match(/<icon>([\s\S]*?)<\/icon>/i);
    const colorMatch = content.match(/<color>([\s\S]*?)<\/color>/i);
    const bodyMatch = content.match(/<body>([\s\S]*?)<\/body>/i);

    const name = (nameMatch ? nameMatch[1].trim() : fallbackName).toLowerCase();
    const title = titleMatch
      ? titleMatch[1].trim()
      : fallbackName.charAt(0).toUpperCase() + fallbackName.slice(1);
    const description = descMatch ? descMatch[1].trim() : `${title} skill`;
    const category = catMatch ? catMatch[1].trim() : 'general';
    const icon = iconMatch ? iconMatch[1].trim() : 'smart_toy';
    const color = colorMatch ? colorMatch[1].trim() : '#a855f7';
    const body = bodyMatch ? bodyMatch[1].trim() : content;

    return {
      id: `/skill:${name}`,
      name,
      title,
      description,
      category,
      icon,
      color,
      location,
      fullPath,
      scope,
      body,
    };
  }

  // 3. Plain markdown fallback
  const firstLine = content.trim().split('\n')[0].replace(/^#+\s*/, '').trim();
  return {
    id: `/skill:${fallbackName}`,
    name: fallbackName,
    title: firstLine || fallbackName,
    description: `${firstLine || fallbackName} skill`,
    category: 'general',
    icon: 'smart_toy',
    color: '#a855f7',
    location,
    fullPath,
    scope,
    body: content.trim(),
  };
}

/**
 * Serializes a skill into the canonical Agent Skills `SKILL.md` format (YAML frontmatter + Markdown body).
 */
export function serializeSkillMarkdown(skill: {
  name: string;
  title: string;
  description: string;
  category?: string;
  icon?: string;
  color?: string;
  body?: string;
}): string {
  const safeDesc = JSON.stringify(skill.description || `${skill.title} skill`);
  const safeTitle = JSON.stringify(skill.title || skill.name);
  return [
    '---',
    `name: ${skill.name}`,
    `description: ${safeDesc}`,
    'metadata:',
    `  title: ${safeTitle}`,
    `  category: ${skill.category || 'general'}`,
    `  icon: ${skill.icon || 'smart_toy'}`,
    `  color: "${skill.color || '#a855f7'}"`,
    '---',
    '',
    (skill.body || '').trim(),
    '',
  ].join('\n');
}

/**
 * Serializes a skill into legacy `SKILL.xml` format when XML serialization is requested.
 */
export function serializeSkillXmlDocument(skill: {
  id: string;
  name: string;
  title: string;
  description: string;
  category?: string;
  icon?: string;
  color?: string;
  body?: string;
}): string {
  return `<skill id="${skill.id}" name="${skill.name}">
  <title>${skill.title}</title>
  <description>${skill.description}</description>
  <category>${skill.category || 'general'}</category>
  <icon>${skill.icon || 'smart_toy'}</icon>
  <color>${skill.color || '#a855f7'}</color>
  <body>
${skill.body || ''}
  </body>
</skill>`;
}
