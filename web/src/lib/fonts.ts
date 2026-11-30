// Heading fonts the couple can pick instead of the theme's own. All ship with the app.
export const DISPLAY_FONTS = {
  playfair: 'Playfair Display',
  garamond: 'EB Garamond',
  fraunces: 'Fraunces',
  lora: 'Lora',
} as const

// Heading sizes relative to the design's own.
export const DISPLAY_SIZES = { smaller: 0.82, small: 0.91, large: 1.1 } as const

export function displayScale(size: string | undefined) {
  return String(DISPLAY_SIZES[size as keyof typeof DISPLAY_SIZES] ?? 1)
}

export type DisplayFont = keyof typeof DISPLAY_FONTS

export function displayFamily(font: string | undefined, fallback: string) {
  const name = DISPLAY_FONTS[font as DisplayFont]
  return name ? `'${name}', Georgia, serif` : fallback
}
