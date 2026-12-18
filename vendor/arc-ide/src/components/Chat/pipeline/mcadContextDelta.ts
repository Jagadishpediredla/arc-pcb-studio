import { useMcadStore } from '../../../stores/mcadStore';
import { getCanonicalActiveProject } from '../../../services/agents/specialists/pico/picoWorkspaceContext';
import { deriveLinkedMcadProjectRoot } from '../../../services/mcad/mcadProjectPaths';

const MCAD_PROMPT_RE = /\b(3d|mcad|cad|enclosure|housing|case|casing|chassis|bracket|mount|standoff|build123d|step|stl|3mf|glb|lid|bezel|vent|flange|mechanical|product\s+design)\b/i;

export function shouldInjectMcadContext(prompt: string): boolean {
  const mcad = useMcadStore.getState();
  if (mcad.activeProject || mcad.activeModelPath) return true;
  return MCAD_PROMPT_RE.test(prompt || '');
}

export function buildMcadContextBlock(): string {
  const mcad = useMcadStore.getState();
  const proj = mcad.activeProject;
  const canonical = getCanonicalActiveProject();
  const linkedProductRoot = canonical ? deriveLinkedMcadProjectRoot(canonical.projectRoot) : null;
  const productsRoot =
    linkedProductRoot && linkedProductRoot.includes('/products/')
      ? linkedProductRoot.slice(0, linkedProductRoot.lastIndexOf('/'))
      : '~/.arc/products';
  const recents = (mcad.recentItems || [])
    .slice(0, 5)
    .map((r) => `${r.name} (${r.path})`)
    .join(' | ');

  if (!proj) {
    return (
      `<mcad_context>\n` +
      `  project: none (empty 3D Product workspace)\n` +
      `  products_root: ${productsRoot}` +
      (canonical
        ? ` | arc_project_info_only: ${canonical.projectName} | linked_product_root: ${linkedProductRoot || 'none'}`
        : '') +
      `\n` +
      (mcad.activeModelPath ? `  standalone_model: ${mcad.activeModelPath}\n` : '') +
      (recents ? `  recent_products: ${recents}\n` : '') +
      `  fast_path: Create modular project under ${productsRoot}/<slug>/ via mcad_project(action="create"), define all parts in 1 call via mcad_project(action="upsert_components"), build+DRC+collision-check via mcad_build_and_verify(project_dir). For targeted edits on existing parts, edit <project_dir>/components/<id>.py directly with edit_file and rebuild.\n` +
      `</mcad_context>`
    );
  }

  const asmModel = proj.assembly?.glb_path || proj.assembly?.step_path || mcad.activeModelPath || 'none';
  const compIds = (proj.components || []).map((c: any) => c.id || c.name).filter(Boolean).join(', ');
  const val = proj.assembly?.validation;
  const drcBrief = val ? `drc: ${val.passed ? 'PASS' : 'FAIL'} (${val.score ?? '?'}/100, errors=${val.error_count ?? 0})` : 'drc: not_built';
  return (
    `<mcad_context>\n` +
    `  project: "${proj.name}" | project_dir: "${proj.project_dir}" | type: ${proj.project_type || 'auto'}\n` +
    `  components_dir: "${proj.project_dir}/components" (edit directly with read_file/edit_file for surgical tweaks) | parts: [${compIds || 'none'}]\n` +
    `  products_root: ${productsRoot}` +
    (canonical
      ? ` | arc_project_info_only: ${canonical.projectName} | linked_product_root: ${linkedProductRoot || 'none'}`
      : '') +
    `\n` +
    `  process: ${proj.process} | material: ${proj.material} | ${drcBrief} | stage: ${proj.stage_state?.current_stage || 'stage_1_requirements_pcb'}${proj.stage_state?.awaiting_user_approval ? ' (awaiting_user_approval)' : ''}\n` +
    `  dirty: ${proj.dirty_components?.length || 0} | active_model: "${asmModel}" | linked_pcb: "${proj.pcb_summary?.pcb_path || 'none'}"\n` +
    (recents ? `  recent_products: ${recents}\n` : '') +
    `</mcad_context>`
  );
}
