export type RuntimeKind = 'container' | 'docker' | 'podman';
export type RuntimePreference = 'auto' | RuntimeKind;

export type DesktopResizeMode = 'remote' | 'scale' | 'none';

export type ContainerPhase =
  | 'stopped'
  | 'starting'
  | 'pulling'
  | 'configuring'
  | 'running'
  | 'in-container'
  | 'error';

export type WorkspaceKind = 'uoftasic' | 'generic' | 'none';

export interface VolareLockInfo {
  pdk?: string;
  volareBuild?: string;
  imageTag?: string;
}

export interface WorkbenchSettings {
  runtime: RuntimePreference;
  image: string;
  imageTag: string;
  containerName: string;
  defaultPdk: string;
  vncPassword: string;
  hostPort: number;
  vncResolution: string;
  resizeMode: DesktopResizeMode;
  clipboardAutoSync: boolean;
  macCmdToCtrl: boolean;
  appleMemory: string;
  appleCpus: number;
  preferHostSurfer: boolean;
  autoStart: boolean;
  checkLineEndings: boolean;
  useDevContainer: boolean;
  /** The course's name, for a course folder that isn't uoftasic/workspace. */
  courseName: string;
  courseManualUrl: string;
  /** The course's PDKs; empty for every PDK in the image. */
  allowedPdks: string[];
}

export interface RuntimeInfo {
  kind: RuntimeKind;
  binary: string;
  version: string;
  available: boolean;
  daemonRunning: boolean;
  detail?: string;
}

export interface PublishedPort {
  hostAddress: string;
  hostPort: number;
  containerPort: number;
  proto: string;
}

export interface MountInfo {
  source: string;
  destination: string;
}

export interface ContainerInspection {
  exists: boolean;
  running: boolean;
  id: string;
  state: string;
  image?: string;
  mounts: MountInfo[];
  publishedPorts: PublishedPort[];
  env: Record<string, string>;
}

export interface StartContainerOptions {
  containerName: string;
  imageRef: string;
  workspacePath: string;
  hostNoVncPort: number;
  containerNoVncPort: number;
  hostVncPort?: number;
  vncPassword: string;
  vncResolution: string;
  novncIndexHtmlPath?: string;
  appleMemory?: string;
  appleCpus?: number;
  onOutput?: (line: string) => void;
}

export interface WorkbenchStatus {
  phase: ContainerPhase;
  runtime?: RuntimeKind;
  containerName: string;
  imageRef: string;
  workspacePath?: string;
  workspaceKind: WorkspaceKind;
  noVncPort?: number;
  noVncUrl?: string;
  vncPassword: string;
  activePdk: string;
  availablePdks: string[];
  /** The course allows one PDK, so there is no PDK switch. */
  pdkPinned: boolean;
  inContainer: boolean;
  mountedSource?: string;
  mountMismatch?: boolean;
  lastError?: string;
}

export interface PdkDefinition {
  id: string;
  label: string;
  foundry: string;
  stdCellLibrary: string;
  klayoutTech: string;
  magicTech: string;
  gfPdkOption?: string;
  supportsKlayoutMagicPcells: boolean;
  /** False for a PDK without a Magic technology (asap7, ics55). */
  hasMagic: boolean;
  /** False for a PDK without XSchem symbols or SPICE models (ics55). */
  hasXschem: boolean;
  /** The tools the PDK works with, for the PDK picker. Empty for a custom PDK. */
  supports: string;
  /** What the PDK can't do, said where a student picks it. Empty when nothing is missing. */
  limits: string;
}

export interface CourseModule {
  name: string;
  hostPath: string;
  containerPath: string;
  hasReadme: boolean;
  docsUrl: string;
}

export type SmokeStatus = 'ok' | 'warn' | 'fail' | 'info';

export interface SmokeCheckItem {
  status: SmokeStatus;
  label: string;
  section: string;
  detail?: string;
}

export interface SmokeTestReport {
  passed: boolean;
  exitCode: number;
  timestamp: string;
  items: SmokeCheckItem[];
  rawOutput: string;
}

export interface HostToWebviewMessage {
  type:
    | 'connect'
    | 'disconnect'
    | 'status'
    | 'clipboardFromHost'
    | 'hostClipboardDone'
    | 'setResizeMode'
    | 'setClipboardAutoSync'
    | 'setMacCmdToCtrl'
    | 'toast';
  wsUrl?: string;
  password?: string;
  resizeMode?: DesktopResizeMode;
  clipboardAutoSync?: boolean;
  macCmdToCtrl?: boolean;
  text?: string;
  phase?: ContainerPhase;
  pdk?: string;
  message?: string;
  runtime?: string;
  noVncUrl?: string;
  /** hostClipboardDone: the requestId of the requestHostClipboard it answers. */
  requestId?: number;
}

export interface WebviewToHostMessage {
  type:
    | 'ready'
    | 'connected'
    | 'disconnected'
    | 'clipboardFromDesktop'
    | 'requestHostClipboard'
    | 'requestReconnect'
    | 'requestStartContainer'
    | 'requestRestartContainer'
    | 'resizeModeChanged'
    | 'clipboardAutoSyncChanged'
    | 'macCmdToCtrlChanged'
    | 'openTerminal'
    | 'launchTool'
    | 'log';
  text?: string;
  reason?: string;
  clean?: boolean;
  resizeMode?: DesktopResizeMode;
  enabled?: boolean;
  tool?: 'xschem' | 'klayout' | 'magic' | 'surfer' | 'terminal';
  level?: 'info' | 'warn' | 'error';
  message?: string;
  /**
   * requestHostClipboard: when set, the host answers with hostClipboardDone
   * and this id once it has posted the clipboard (or found nothing to post).
   */
  requestId?: number;
}
