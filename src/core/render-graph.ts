import { runFilterPass, FULLSCREEN_VERT, type PassInput } from './filter-pass';

/**
 * One step of the graph: a fragment shader that turns a picture into a picture of the same size.
 * `key` summarizes the settings, so two equal settings give the same key and the cached result can be reused.
 */
export interface Stage<S> {
  id: string;
  fragment: string;
  isNeutral(settings: S): boolean;
  key(settings: S): string;
  /** Sets the uniforms of this stage's shader (the program is already in use). */
  uniforms(gl: WebGL2RenderingContext, program: WebGLProgram, settings: S): void;
}

/** A stage with its settings type erased, so stages of different kinds can sit in one list. */
export interface AnyStage {
  id: string;
  fragment: string;
  isNeutral(settings: never): boolean;
  key(settings: never): string;
  uniforms(gl: WebGL2RenderingContext, program: WebGLProgram, settings: never): void;
}
export const defineStage = <S>(stage: Stage<S>): AnyStage => stage as unknown as AnyStage;

interface Cached {
  /** The settings key plus the id of the input it was computed from. */
  key: string;
  texture: WebGLTexture;
  /** Unique id of the texture, used in the keys of the stages after it. */
  id: number;
}

/**
 * The passes that run before the develop shader, as a short chain: source, then each stage in order.
 * Every stage keeps its result. When settings change, only the stages whose settings changed, and the ones
 * after them, are computed again. A neutral stage is skipped and costs nothing. The develop shader reads
 * `output`, which is always a complete, consistent chain: a new chain replaces the old one only when
 * every stage of it is done, and a pass that is replaced by a newer request is thrown away.
 */
export class RenderGraph {
  private source: PassInput | null = null;
  private cached = new Map<string, Cached>();
  private programs = new Map<string, WebGLProgram>();
  private job = 0;
  private nextId = 1;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly vao: WebGLVertexArrayObject | null,
    private readonly stages: readonly AnyStage[],
    private readonly createProgram: (vertex: string, fragment: string) => WebGLProgram,
  ) {}

  /** The texture the develop shader should read, or null when the source itself should be used. */
  get output(): WebGLTexture | null {
    for (let i = this.stages.length - 1; i >= 0; i--) {
      const hit = this.cached.get(this.stages[i].id);
      if (hit) return hit.texture;
    }
    return null;
  }

  /** Sets the photo the chain starts from. The old results belong to another photo, so they are dropped. */
  setSource(source: PassInput | null): void {
    this.job++;
    this.source = source;
    this.clear();
  }

  /** Drops every cached result and stops a pass that is running. */
  clear(): void {
    this.job++;
    for (const hit of this.cached.values()) this.gl.deleteTexture(hit.texture);
    this.cached.clear();
  }

  /**
   * Brings the chain in line with these settings (one entry per stage id). Resolves to true when the new
   * chain is in use, and to false when this request was replaced by a newer one or the photo changed.
   * While it runs, the previous chain stays in use.
   */
  async configure(settings: Readonly<Record<string, unknown>>): Promise<boolean> {
    const { gl, source } = this;
    if (!source) return false;
    const job = ++this.job;
    const cancelled = (): boolean => job !== this.job;

    const next = new Map<string, Cached>();
    const fresh: Cached[] = [];
    let current: PassInput = source;
    let currentId = 0;
    const discard = (): void => { for (const entry of fresh) gl.deleteTexture(entry.texture); };
    try {
      for (const stage of this.stages) {
        const value = settings[stage.id] as never;
        if (stage.isNeutral(value)) continue;
        const key = `${stage.key(value)}@${currentId}`;
        const old = this.cached.get(stage.id);
        let entry: Cached;
        if (old && old.key === key) {
          entry = old;
        } else {
          let program = this.programs.get(stage.id);
          if (!program) {
            program = this.createProgram(FULLSCREEN_VERT, stage.fragment);
            this.programs.set(stage.id, program);
          }
          const texture = await runFilterPass(gl, this.vao, program, current, (p) => stage.uniforms(gl, p, value), cancelled);
          if (!texture) { discard(); return false; }
          if (cancelled()) { gl.deleteTexture(texture); discard(); return false; }
          entry = { key, texture, id: this.nextId++ };
          fresh.push(entry);
        }
        next.set(stage.id, entry);
        current = { ...current, texture: entry.texture };
        currentId = entry.id;
      }
    } catch (error) {
      discard();
      throw error;
    }
    if (cancelled()) { discard(); return false; }

    // Commit: results that are not part of the new chain are no longer needed.
    for (const [id, entry] of this.cached) if (next.get(id) !== entry) gl.deleteTexture(entry.texture);
    this.cached = next;
    return true;
  }
}
