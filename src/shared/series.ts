/**
 * A series (V19, GLOSSARY: Series): tracks deliberately linked, such as an EP, so their visions
 * share a family look instead of avoiding each other. A track is in at most one series.
 */
export interface Series {
  id: number
  name: string
  /** Its tracks, in the order they joined. */
  trackIds: number[]
}
