import type { BankParser } from '../types'
import { bofa } from './bofa'
import { chase } from './chase'

/** Bank-specific parsers, tried in order (the detected bank first). Each returns null when the layout isn't its own. */
export const PARSERS: BankParser[] = [bofa, chase]
