export const AVATAR_TONE_CLASSES: Record<string, string> = {
  violet: 'bg-violet-500/12 text-violet-700 border-violet-500/20 dark:bg-violet-500/18 dark:text-violet-300 dark:border-violet-500/30',
  sky: 'bg-sky-500/12 text-sky-700 border-sky-500/20 dark:bg-sky-500/18 dark:text-sky-300 dark:border-sky-500/30',
  emerald: 'bg-emerald-500/12 text-emerald-700 border-emerald-500/20 dark:bg-emerald-500/18 dark:text-emerald-300 dark:border-emerald-500/30',
  amber: 'bg-amber-500/12 text-amber-700 border-amber-500/25 dark:bg-amber-500/18 dark:text-amber-300 dark:border-amber-500/30',
  rose: 'bg-rose-500/12 text-rose-700 border-rose-500/20 dark:bg-rose-500/18 dark:text-rose-300 dark:border-rose-500/30',
  indigo: 'bg-indigo-500/12 text-indigo-700 border-indigo-500/20 dark:bg-indigo-500/18 dark:text-indigo-300 dark:border-indigo-500/30',
  teal: 'bg-teal-500/12 text-teal-700 border-teal-500/20 dark:bg-teal-500/18 dark:text-teal-300 dark:border-teal-500/30',
  orange: 'bg-orange-500/12 text-orange-700 border-orange-500/20 dark:bg-orange-500/18 dark:text-orange-300 dark:border-orange-500/30',
  zinc: 'bg-zinc-500/12 text-zinc-700 border-zinc-500/20 dark:bg-zinc-500/20 dark:text-zinc-300 dark:border-zinc-500/30',
};

export const PARTICIPANT_DOT_CLASSES: Record<string, string> = {
  violet: 'bg-violet-600 dark:bg-violet-400',
  sky: 'bg-sky-600 dark:bg-sky-400',
  emerald: 'bg-emerald-600 dark:bg-emerald-400',
  amber: 'bg-amber-600 dark:bg-amber-400',
  rose: 'bg-rose-600 dark:bg-rose-400',
  indigo: 'bg-indigo-600 dark:bg-indigo-400',
  teal: 'bg-teal-600 dark:bg-teal-400',
  orange: 'bg-orange-600 dark:bg-orange-400',
  zinc: 'bg-zinc-500 dark:bg-zinc-400',
};

export const INTENT_TONE_CLASSES: Record<string, string> = {
  info: 'bg-blue-500/10 text-blue-700 border-blue-500/20 dark:bg-blue-500/18 dark:text-blue-300 dark:border-blue-500/30',
  ok: 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20 dark:bg-emerald-500/18 dark:text-emerald-300 dark:border-emerald-500/30',
  warn: 'bg-amber-500/12 text-amber-700 border-amber-500/25 dark:bg-amber-500/18 dark:text-amber-300 dark:border-amber-500/30',
  err: 'bg-red-500/10 text-red-700 border-red-500/20 dark:bg-red-500/18 dark:text-red-300 dark:border-red-500/30',
  neutral: 'bg-secondary text-secondary-foreground border-border',
};

export const BOT_SEV_ICON_CLASSES: Record<string, string> = {
  err: 'text-red-600 dark:text-red-400',
  warn: 'text-amber-600 dark:text-amber-400',
  ok: 'text-emerald-600 dark:text-emerald-400',
  neutral: 'text-muted-foreground',
};

export function getAvatarToneClass(tone?: string): string {
  return AVATAR_TONE_CLASSES[tone || 'zinc'] || AVATAR_TONE_CLASSES.zinc;
}

export function getParticipantDotClass(tone?: string): string {
  return PARTICIPANT_DOT_CLASSES[tone || 'zinc'] || PARTICIPANT_DOT_CLASSES.zinc;
}

export function getIntentToneClass(tone?: string): string {
  return INTENT_TONE_CLASSES[tone || 'neutral'] || INTENT_TONE_CLASSES.neutral;
}

export function getBotSeverityClass(sev?: string): string {
  return BOT_SEV_ICON_CLASSES[sev || 'neutral'] || BOT_SEV_ICON_CLASSES.neutral;
}
