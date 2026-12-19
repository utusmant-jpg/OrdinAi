export type CompanionWorkspaceCommand = Record<string, unknown> & {
  type: string;
};
export type CompanionWorkspaceCommandContext = {
  signal: AbortSignal;
  progress(progress: {
    step: string;
    detail?: string;
    completed?: number;
    total?: number;
    partialText?: string;
    threadId?: string;
  }): void;
  approval(payload: unknown): Promise<'share' | 'keep-local'>;
};
export type CompanionWorkspaceCommandResult = {
  revision: number;
  result: Record<string, unknown>;
};
export type CompanionCommandHandler = (
  command: CompanionWorkspaceCommand,
  context: CompanionWorkspaceCommandContext
) => Promise<CompanionWorkspaceCommandResult>;
export type CompanionCommandBridge = {
  onExecute(listener: CompanionCommandHandler): () => void;
};

declare global {
  interface Window {
    ordinCompanionCommands?: CompanionCommandBridge;
  }
}
