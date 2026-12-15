import type { BankParser } from '../types'
import { bofa } from './bofa'

/** Bank-specific parsers, tried in order. Each returns null when the layout isn't its own. */
export const PARSERS: BankParser[] = [bofa]
