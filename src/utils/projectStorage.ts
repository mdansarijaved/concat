import { EditorState } from '../types/editor';

const STORAGE_KEY = 'concat_studio_project_v3';

export function saveProjectToStorage(state: EditorState) {
  if (typeof window === 'undefined') return;
  try {
    // Filter out ephemeral blob: URLs that won't survive hard reloads
    const persistableMedia = state.mediaLibrary.filter(
      (m) => !m.url || !m.url.startsWith('blob:')
    );
    const validMediaIds = new Set(persistableMedia.map((m) => m.id));

    const cleanState: EditorState = {
      ...state,
      mediaLibrary: persistableMedia,
      sequences: state.sequences.map((seq) => ({
        ...seq,
        clips: seq.clips.filter((c) => !c.mediaId || validMediaIds.has(c.mediaId)),
      })),
    };

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cleanState));
  } catch {
    // Ignore quota exceeded errors gracefully
  }
}

export function loadProjectFromStorage(): EditorState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as EditorState;
    if (
      parsed &&
      typeof parsed.projectName === 'string' &&
      Array.isArray(parsed.sequences) &&
      parsed.sequences.length > 0 &&
      Array.isArray(parsed.mediaLibrary)
    ) {
      return parsed;
    }
  } catch {
    // ignore corrupt storage
  }
  return null;
}

export function clearSavedProject() {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
