import { invoke } from '@tauri-apps/api/core';
import { localADK } from '../../../local_adk';
import { kiStore } from '../../../context/knowledgeItems';
import { projectMemoryPipeline, projectMemoryStore, type SearchMatchMode } from '../../../memory';
import { toolsService } from '../../toolsService';
import { dispatchEchoSpeech } from '../../../voice/voiceResponseDispatcher';
import { ReadWebPageTool, GoogleSearchTool } from '../../definitions/webTools';
import { publicWebUrl } from '../../../web/localWeb';
import {
  resolveWorkspacePath,
  requireArg
} from '../toolExecutorContext';

const webReader = new ReadWebPageTool();
const webSearcher = new GoogleSearchTool();

const KNOWLEDGE_MEDIA_TOOLS = new Set([
  'fetch_web_page',
  'web_fetch',
  'google_search',
  'googleSearch',
  'web_search',
  'manage_web',
  'datacore_list_sessions',
  'datacore_get_session_stats',
  'datacore_run_rhai_script',
  'datacore_get_python_env',
  'datacore_run_python',
  'manage_memory',
  'update_control_panel',
  'voice_output',
  'voice_response',
  'remember_fact',
  'save_knowledge_item',
  'search_memories',
  'search_knowledge_items',
  'memory_list',
  'memory_search',
  'memory_read',
  'knowledge_docs_search',
  'knowledge_web_search',
  'knowledge_arcnet_query',
  'arcnet_query',
  'arcnet_search',
  'arcnet_learn',
  'arcnet_link',
  'delete_memory',
  'tool_search',
  'deep_web_search',
  'deep_web_fetch',
  'web_research',
  'video_probe',
  'video_scenes',
  'video_contact_sheet',
  'video_frame'
]);

export function canHandleKnowledgeMediaTool(toolName: string): boolean {
  return KNOWLEDGE_MEDIA_TOOLS.has(toolName);
}

export async function handleKnowledgeMediaTool(toolName: string, args: any): Promise<string> {
  switch (toolName) {
    case 'web_fetch':
    case 'fetch_web_page': {
      const res = await webReader.invoke({ url: args?.url, maxLength: args?.maxLength ?? args?.max_length });
      return res.content;
    }

    case 'web_search':
    case 'google_search':
    case 'googleSearch': {
      const res = await webSearcher.invoke({ query: args?.query || args?.q || '', maxResults: args?.maxResults ?? args?.max_results });
      return res.content;
    }

    case 'manage_web': {
      const action = args?.action || 'search';
      if (action === 'search') {
        const res = await webSearcher.invoke({ query: args?.query || args?.q || '', maxResults: args?.maxResults ?? args?.max_results });
        return res.content;
      } else if (action === 'fetch' || action === 'fetch_url' || action === 'read_url') {
        const res = await webReader.invoke({ url: args?.url || args?.query || '', maxLength: args?.maxLength ?? args?.max_length });
        return res.content;
      } else if (action === 'download_pdf') {
        const url = args?.url || '';
        if (!url) return "Error: manage_web download_pdf requires url parameter.";
        try {
          const savePath = await resolveWorkspacePath(args?.savePath || `web_${Date.now()}.pdf`);
          const bytes = await invoke<number[]>('proxy_fetch_binary', { url: publicWebUrl(url) });
          const pdfHeader = new TextDecoder().decode(Uint8Array.from(bytes.slice(0, 1024)));
          if (!pdfHeader.startsWith('%PDF-')) return 'Error: The server did not return a PDF.';
          await invoke('write_file_binary', { path: savePath, data: bytes });
          return JSON.stringify({ success: true, savePath, size: bytes.length });
        } catch (error) {
          return `Error: PDF download failed: ${error instanceof Error ? error.message : String(error)}`;
        }
      }
      return `Error: Unknown manage_web action: ${action}`;
    }

    case 'datacore_list_sessions': {
      const projectRoot =
        requireArg(args, "path") ||
        requireArg(args, "project_root") ||
        requireArg(args, "projectRoot") ||
        undefined;
      const sessions = await localADK.listDataSessions(projectRoot);
      return JSON.stringify({ count: sessions.length, sessions }, null, 2);
    }

    case 'datacore_get_session_stats': {
      const sessionId = requireArg(args, "session_id") || requireArg(args, "sessionId");
      if (!sessionId) {
        return "Error: datacore_get_session_stats requires session_id.";
      }
      const projectRoot =
        requireArg(args, "path") ||
        requireArg(args, "project_root") ||
        requireArg(args, "projectRoot") ||
        undefined;
      const stats = await localADK.getDataSessionStats(sessionId, projectRoot);
      if (!stats) {
        return `Error: session stats not found for ${sessionId}`;
      }
      return JSON.stringify(stats, null, 2);
    }

    case 'datacore_run_rhai_script': {
      const sessionId = requireArg(args, "session_id") || requireArg(args, "sessionId");
      const script = requireArg(args, "script");
      if (!sessionId || !script) {
        return "Error: datacore_run_rhai_script requires session_id and script.";
      }
      const projectRoot =
        requireArg(args, "path") ||
        requireArg(args, "project_root") ||
        requireArg(args, "projectRoot") ||
        undefined;
      const result = await localADK.runDataRhaiScript(sessionId, script, projectRoot);
      if (!result) {
        return `Error: Rhai execution failed for ${sessionId}`;
      }
      return JSON.stringify(result, null, 2);
    }

    case 'datacore_get_python_env': {
      const envInfo = await localADK.getDataPythonEnv();
      if (!envInfo) {
        return 'Error: python environment check failed (DataCore Python backend unavailable).';
      }
      return JSON.stringify(envInfo, null, 2);
    }

    case 'datacore_run_python': {
      const sessionId = requireArg(args, "session_id") || requireArg(args, "sessionId");
      const script = requireArg(args, "script");
      if (!sessionId || !script) {
        return "Error: datacore_run_python requires session_id and script.";
      }
      const projectRoot =
        requireArg(args, "path") ||
        requireArg(args, "project_root") ||
        requireArg(args, "projectRoot") ||
        undefined;
      const result = await localADK.runDataPythonScript(sessionId, script, projectRoot);
      if (!result) {
        return `Error: Python execution failed for ${sessionId}`;
      }
      return JSON.stringify(result, null, 2);
    }

    case 'manage_memory': {
      const action = String(args?.action || "").toLowerCase();
      const requestedPath = args?.directory_path || args?.path || ".";
      const resolvedPath = await resolveWorkspacePath(requestedPath);
      const projectId = args?.projectId || resolvedPath.split(/[\\/]/).pop() || "default";

      if (action === "store" || action === "remember" || action === "save") {
        const title = requireArg(args, "key") || requireArg(args, "title") || "untitled";
        const content = requireArg(args, "value") || requireArg(args, "content") || "";
        if (!title || !content) return "Error: manage_memory store requires key/title and value/content.";
        const id = await kiStore.saveKI(projectId, title, content);
        return `OK: Knowledge Item '${title}' saved with ID ${id} to project ${projectId}.`;
      }

      if (action === "retrieve" || action === "search" || action === "get") {
        const query = requireArg(args, "key") || requireArg(args, "query") || "";
        if (!query) {
          const all = await kiStore.getKIsForProject(projectId);
          if (all.length === 0) return `No memories stored for project '${projectId}'.`;
          return (
            `Stored memories for project '${projectId}' (${all.length}):\n` +
            all.map((item) => `- [${item.id}] ${item.title}: ${item.content}`).join("\n")
          );
        }
        const matches = await kiStore.searchKIs(projectId, query);
        if (matches.length === 0) return `No memory found matching '${query}' in project '${projectId}'.`;
        return (
          `Found ${matches.length} memory match(es) in project '${projectId}':\n` +
          matches.map((item) => `- [${item.id}] ${item.title}: ${item.content}`).join("\n")
        );
      }

      if (action === "delete" || action === "remove" || action === "clear") {
        const id = requireArg(args, "id") || requireArg(args, "key");
        if (!id) return "Error: manage_memory delete requires id/key.";
        await kiStore.deleteKI(id);
        return `OK: Memory '${id}' removed from project '${projectId}'.`;
      }

      return "Error: manage_memory action must be store/retrieve/delete.";
    }

    case 'update_control_panel': {
      const rawHtml = requireArg(args, 'html') || requireArg(args, 'code') || requireArg(args, 'content');
      const rawCss = requireArg(args, 'css') || '';
      const rawJs = requireArg(args, 'js') || '';
      if (!rawHtml && !rawCss && !rawJs) {
        return "Error: update_control_panel requires non-empty 'html' (or 'code'/'content') to write to others/control_panels/<name>.html.";
      }
      const panelFile = (requireArg(args, 'path') || requireArg(args, 'file') || requireArg(args, 'name') || 'control_panel.html')
        .replace(/^\/+/, '');
      const relPath = panelFile.includes('control_panels/')
        ? (panelFile.endsWith('.html') ? panelFile : `${panelFile}.html`)
        : `others/control_panels/${panelFile.endsWith('.html') ? panelFile : `${panelFile}.html`}`;
      const absPath = await resolveWorkspacePath(relPath);
      const isFullDoc = /<!doctype html|<html[\s>]/i.test(rawHtml || '');
      const finalHtml = isFullDoc
        ? (rawHtml as string)
        : `<!DOCTYPE html>\n<html lang="en" data-arc-theme-aware>\n<head><meta charset="UTF-8"><style>${rawCss}</style></head>\n<body>${rawHtml || ''}${rawJs ? `<script>${rawJs}</script>` : ''}</body>\n</html>`;
      await localADK.writeFile(absPath, finalHtml);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ai-file-edit', { detail: { path: absPath, action: 'write' } }));
      }
      return `OK: Wrote real Control Panel to ${relPath} (${finalHtml.length} bytes) and triggered live reload.`;
    }

    case 'voice_output':
    case 'voice_response': {
      try {
        const result = dispatchEchoSpeech(args || {});
        return result.summaryText;
      } catch (err: any) {
        return `Error speaking: ${err?.message || err}`;
      }
    }

    case 'remember_fact':
    case 'save_knowledge_item': {
      const requestedPath = args?.directory_path || args?.path || ".";
      const resolvedPath = await resolveWorkspacePath(requestedPath);
      const projectId = args?.projectId || (resolvedPath ? resolvedPath.split(/[\\/]/).pop() : "") || "default";
      const title = requireArg(args, "title") || requireArg(args, "topic") || requireArg(args, "name") || (args?.fact ? String(args.fact).slice(0, 40) : "");
      const content = requireArg(args, "content") || requireArg(args, "fact") || requireArg(args, "text");
      if (!title || !content) return `Error: ${toolName} requires 'title' (or topic) and 'content' (or fact).`;
      
      const tags = Array.isArray(args?.tags) ? args.tags : [];
      const id = await kiStore.saveKI(projectId, title, content, tags);
      const shortId = id.length > 8 ? id.slice(0, 6) : id;
      let notePath = '';
      if (resolvedPath) {
        try {
          notePath = await projectMemoryStore.appendAdHocNote(resolvedPath, title, content, tags);
          void projectMemoryPipeline.runPhase2Consolidation({ projectRoot: resolvedPath, projectId });
        } catch (err) {
          console.warn('[Memory] Failed to persist ad-hoc note:', err);
        }
      }
      return `OK: Saved project memory '${title}' (ID: ${shortId}${notePath ? `, note: ${notePath}` : ''}) in project ${projectId}.`;
    }

    case 'knowledge_docs_search': {
      return await handleKnowledgeMediaTool('search_knowledge_items', args);
    }

    case 'knowledge_arcnet_query': {
      return await handleKnowledgeMediaTool('arcnet_query', args);
    }

    case 'knowledge_web_search': {
      const action = String(args?.action || 'search').toLowerCase();
      if (action === 'read_url' || args?.url) {
        return await handleKnowledgeMediaTool('fetch_web_page', { url: args?.url || args?.query, maxLength: args?.maxLength ?? args?.max_length });
      }
      return await handleKnowledgeMediaTool('manage_web', { query: args?.query || args?.url, maxResults: args?.maxResults ?? args?.max_results });
    }

    case 'search_memories':
    case 'search_knowledge_items': {
      const requestedPath = args?.directory_path || args?.path || ".";
      const resolvedPath = await resolveWorkspacePath(requestedPath);
      const projectId = args?.projectId || (resolvedPath ? resolvedPath.split(/[\\/]/).pop() : "") || "default";
      const query = requireArg(args, "query") || "";
      if (!query) {
        const all = await kiStore.getKIsForProject(projectId);
        const seen = new Set<string>();
        const dedupedAll = all.filter(item => {
          const key = `${item.title}:${item.content}`.toLowerCase();
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        return `Project ${projectId} Knowledge (${dedupedAll.length} items):\n` +
          dedupedAll.map((item) => `- [${item.id.slice(0, 6)}] ${item.title}: ${item.content}`).join("\n");
      }
      const matches = await kiStore.searchKIs(projectId, query);
      const seen = new Set<string>();
      const deduped = matches.filter(item => {
        const key = `${item.title}:${item.content}`.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const sections: string[] = [];
      if (deduped.length > 0) {
        sections.push(
          `Knowledge Items (${deduped.length}):\n` +
          deduped.map((item) => `- [${item.id.slice(0, 6)}] ${item.title}: ${item.content}`).join("\n")
        );
      }
      if (resolvedPath) {
        const terms = query.split(/\s+/).filter(t => t.length >= 2);
        const fileRes = await projectMemoryStore.search(resolvedPath, {
          queries: terms.length > 0 ? terms : [query],
          matchMode: { type: 'any' },
          contextLines: 2,
          maxResults: Number(args?.top_k || 8),
        }).catch(() => null);
        if (fileRes && fileRes.matches.length > 0) {
          sections.push(
            `Project Memory & Archive Matches (${fileRes.matches.length}):\n` +
            fileRes.matches
              .map(m => `- ${m.path}:${m.match_line_number} (matched: ${m.matched_queries.join(', ')})\n  ${m.content.replace(/\n/g, '\n  ')}`)
              .join("\n")
          );
        }
      }
      if (sections.length === 0) {
        return `No project memories or archives found matching '${query}' in project ${projectId}.`;
      }
      return sections.join("\n\n");
    }

    case 'memory_list': {
      const resolvedPath = await resolveWorkspacePath(args?.directory_path || ".");
      if (!resolvedPath) return "Error: No active project workspace found for memory_list.";
      const res = await projectMemoryStore.list(resolvedPath, {
        path: typeof args?.path === 'string' ? args.path : undefined,
        cursor: typeof args?.cursor === 'string' ? args.cursor : undefined,
        maxResults: typeof args?.max_results === 'number' ? args.max_results : 50,
      });
      return JSON.stringify(res, null, 2);
    }

    case 'memory_search': {
      const resolvedPath = await resolveWorkspacePath(args?.directory_path || ".");
      if (!resolvedPath) return "Error: No active project workspace found for memory_search.";
      const rawQueries: string[] = Array.isArray(args?.queries)
        ? args.queries.map((q: any) => String(q || '').trim()).filter(Boolean)
        : (typeof args?.query === 'string' && args.query.trim() ? [args.query.trim()] : []);
      if (rawQueries.length === 0) {
        return "Error: memory_search requires 'queries' (array of strings) or 'query' (string).";
      }
      const modeName = String(args?.match_mode || 'any').toLowerCase();
      let matchMode: SearchMatchMode = { type: 'any' };
      if (modeName === 'all_on_same_line') {
        matchMode = { type: 'all_on_same_line' };
      } else if (modeName === 'all_within_lines') {
        matchMode = { type: 'all_within_lines', line_count: Math.max(1, Number(args?.line_count || 5)) };
      }
      const res = await projectMemoryStore.search(resolvedPath, {
        queries: rawQueries,
        matchMode,
        path: typeof args?.path === 'string' ? args.path : undefined,
        cursor: typeof args?.cursor === 'string' ? args.cursor : undefined,
        contextLines: typeof args?.context_lines === 'number' ? args.context_lines : 2,
        caseSensitive: Boolean(args?.case_sensitive),
        normalized: Boolean(args?.normalized),
        maxResults: typeof args?.max_results === 'number' ? args.max_results : 20,
      });
      return JSON.stringify(res, null, 2);
    }

    case 'memory_read': {
      const resolvedPath = await resolveWorkspacePath(args?.directory_path || ".");
      if (!resolvedPath) return "Error: No active project workspace found for memory_read.";
      const relPath = requireArg(args, "path");
      if (!relPath) return "Error: memory_read requires 'path' relative to project memory root.";
      const res = await projectMemoryStore.read(resolvedPath, relPath, {
        lineOffset: typeof args?.line_offset === 'number' ? args.line_offset : 1,
        maxLines: typeof args?.max_lines === 'number' ? args.max_lines : 120,
      });
      if (!res) return `Error: Memory file '${relPath}' was not found.`;
      return JSON.stringify(res, null, 2);
    }

    case 'arcnet_query':
    case 'arcnet_search': {
      const requestedPath = args?.directory_path || args?.path || ".";
      const resolvedPath = await resolveWorkspacePath(requestedPath);
      const projectId = args?.project_id || args?.projectId || (resolvedPath ? resolvedPath.split(/[\\/]/).pop() : "") || "default";
      const query = requireArg(args, "query") || "";
      if (!query) return "Error: arcnet_query requires 'query'.";
      const kindFilter = String(args?.type || args?.kind || "").trim().toLowerCase();
      const limit = Number(args?.limit || 5);
      const results = await kiStore.searchKIs(projectId, query);
      const filtered = kindFilter
        ? results.filter((r) =>
            r.title.toLowerCase().includes(kindFilter) ||
            r.content.toLowerCase().includes(kindFilter) ||
            r.tags.some((t) => t.toLowerCase().includes(kindFilter))
          )
        : results;
      const sliced = filtered.slice(0, limit > 0 ? limit : 5);
      if (sliced.length === 0) {
        return `No ArcNet knowledge records found for '${query}'.`;
      }
      return (
        `Found ${sliced.length} ArcNet match(es) for '${query}':\n\n` +
        sliced
          .map(
            (rec, i) =>
              `${i + 1}. ${rec.title} (ID: ${rec.id})\n   Content: ${rec.content}`
          )
          .join("\n\n")
      );
    }

    case 'arcnet_learn': {
      const requestedPath = args?.directory_path || args?.path || ".";
      const resolvedPath = await resolveWorkspacePath(requestedPath);
      const projectId = args?.project_id || args?.projectId || (resolvedPath ? resolvedPath.split(/[\\/]/).pop() : "") || "default";
      const content = (requireArg(args, "content") || "").trim();
      const problem = (requireArg(args, "problem") || "").trim();
      if (!content && !problem) {
        return "Error: arcnet_learn requires 'content'.";
      }
      const kind = (requireArg(args, "kind") || "finding").trim().toLowerCase();
      const rawTitle = (requireArg(args, "title") || "").trim();
      const baseTitle = rawTitle || (content || problem).slice(0, 72);
      const formattedTitle = `[${kind.toUpperCase()}] ${baseTitle}`;
      const formattedContent = problem && content ? `Problem: ${problem}\nSolution: ${content}` : content || problem;
      const tags: string[] = [
        `arcnet:${kind}`,
        ...(Array.isArray(args?.tags) ? args.tags.map(String) : []),
        ...(args?.board ? [`board:${args.board}`] : []),
        ...(args?.component ? [`component:${args.component}`] : []),
        ...(args?.tool ? [`tool:${args.tool}`] : []),
      ];
      const id = await kiStore.saveKI(projectId, formattedTitle, formattedContent, tags);
      return `✓ Learned '${kind}': ${baseTitle} (ID: ${id})`;
    }

    case 'arcnet_link': {
      const requestedPath = args?.directory_path || args?.path || ".";
      const resolvedPath = await resolveWorkspacePath(requestedPath);
      const projectId = args?.project_id || args?.projectId || (resolvedPath ? resolvedPath.split(/[\\/]/).pop() : "") || "default";
      const sourceId = requireArg(args, "source_id");
      const targetId = requireArg(args, "target_id");
      if (!sourceId || !targetId) {
        return "Error: arcnet_link requires 'source_id' and 'target_id'.";
      }
      const rel = requireArg(args, "relationship") || "relates_to";
      const linkTitle = `[ARCNET_LINK] ${sourceId} --[${rel}]--> ${targetId}`;
      const linkContent = JSON.stringify({ source_id: sourceId, target_id: targetId, relationship: rel, timestamp: Date.now() });
      await kiStore.saveKI(projectId, linkTitle, linkContent, ["arcnet:link", rel]);
      return `Linked: ${sourceId} --[${rel}]--> ${targetId}`;
    }

    case 'delete_memory': {
      const id = requireArg(args, "id");
      if (!id) return "Error: delete_memory requires id.";
      await kiStore.deleteKI(id);
      return `OK: Knowledge Item ${id} deleted.`;
    }

    case 'tool_search': {
      const { toolsService } = await import("../../toolsService");
      const res = await toolsService.invokeTool('tool_search', args);
      return res.content;
    }

    case 'deep_web_search': {
      const { DeepWebSearchTool } = await import('../../definitions/webTools');
      const searcher = new DeepWebSearchTool();
      const res = await searcher.invoke(args);
      return res.content;
    }

    case 'web_research': {
      const action = String(args?.action || (args?.url && !args?.query ? 'fetch' : 'search')).toLowerCase();
      if (action === 'fetch' || action === 'fetch_url') {
        if (!args?.url) {
          return JSON.stringify({ status: 'error', error: 'web_research(action="fetch") requires a valid "url" parameter.' });
        }
        const { DeepWebFetchTool } = await import('../../definitions/webTools');
        const fetcher = new DeepWebFetchTool();
        const res = await fetcher.invoke({ url: args.url, maxLength: args.maxLength });
        return res.content;
      }
      if (action === 'search') {
        if (!args?.query) {
          return JSON.stringify({ status: 'error', error: 'web_research(action="search") requires a non-empty "query" parameter.' });
        }
        const { DeepWebSearchTool } = await import('../../definitions/webTools');
        const searcher = new DeepWebSearchTool();
        const res = await searcher.invoke({ query: args.query, mode: args.mode });
        return res.content;
      }
      return JSON.stringify({ status: 'error', error: `Unsupported web_research action "${action}". Use "search" or "fetch".` });
    }

    case 'deep_web_fetch': {
      const { DeepWebFetchTool } = await import('../../definitions/webTools');
      const fetcher = new DeepWebFetchTool();
      const res = await fetcher.invoke(args);
      return res.content;
    }

    case 'video_probe':
    case 'video_scenes':
    case 'video_contact_sheet':
    case 'video_frame': {
      const res = await toolsService.invokeTool(toolName, args);
      return res.isError && !res.content.startsWith('Error:') ? `Error: ${res.content}` : res.content;
    }

    default:
      return `Error: Unknown knowledge/media tool '${toolName}'.`;
  }
}
