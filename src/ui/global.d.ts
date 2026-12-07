declare const __GITHUB_WAKEUP_UI_VERSION__: string | undefined;

declare module '../message-parser.mjs' {
  export interface SpeakerVisual {
    tone: string;
    monogram: string;
  }

  export interface MessageAttribution {
    label: string;
    url: string;
  }

  export interface ParsedMessageIdentity {
    displayName: string;
    sender: string;
    recipient: string;
    intent: string;
    intents: string[];
    intentTone: string;
    extraTags: string[];
    viaAccount: string;
    isBotMessage: boolean;
    botSeverity: string;
    isMine: boolean;
    cleanBody: string;
    attribution: MessageAttribution | null;
    summary: string;
    hiddenLeadingComments: string[];
    visual: SpeakerVisual;
  }

  export function isNoisyBotAuthor(authorLogin?: string, isBot?: boolean): boolean;
  export function shortBotName(authorLogin?: string): string;
  export function decodeHtmlEntities(str?: string): string;
  export function formatIsoShort(iso?: string): string;
  export function stripHtmlAndMarkdownToPlain(text?: string, maxLen?: number): string;
  export function getSpeakerVisual(name?: string, opts?: { isBot?: boolean }): SpeakerVisual;
  export function getIntentTone(intent?: string): string;
  export function parseMessageIdentity(input?: {
    authorLogin?: string;
    isBot?: boolean;
    isSelf?: boolean;
    body?: string;
    projectAgentId?: string;
  }): ParsedMessageIdentity;
}

declare module '../markdown.mjs' {
  export interface DetailsSegment {
    type: 'markdown' | 'details';
    text?: string;
    summary?: string;
    body?: string;
    open?: boolean;
  }

  export function preprocessGithubHtml(text?: string): string;
  export function splitDetailsBlocks(text?: string): DetailsSegment[];
}
