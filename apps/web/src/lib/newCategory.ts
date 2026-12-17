/**
 * "+ New category…" in any category picker opens one dialog, mounted once in the app layout,
 * and resolves with the new category's id (or null if cancelled).
 */
export const NEW_CATEGORY = '__new_category__'

type Opener = () => Promise<string | null>
let opener: Opener | null = null
let allowed = false

export function registerNewCategory(fn: Opener | null, canAdd: boolean) { opener = fn; allowed = canAdd }
export const canAddCategory = () => allowed && opener !== null
export const newCategory = (): Promise<string | null> => (opener ? opener() : Promise.resolve(null))
