import { describe, expect, it } from 'vitest'
import { normalize } from '../src/normalize'

const n = (descriptionRaw: string) => normalize({ descriptionRaw })

describe('normalize', () => {
  it('reads card purchases: merchant, category code, no card numbers or references', () => {
    const r = n('CHECKCARD 0103 JOHN LUCAS PIZZA LEVITTOWN PA 24453886004000016300105 CKCD 5812 XXXXXXXXXXXX6998 XXXX XXXX XXXX 6998')
    expect(r).toEqual({ merchant: 'JOHN LUCAS PIZZA', mcc: '5812', description: 'CHECKCARD 0103 JOHN LUCAS PIZZA LEVITTOWN PA' })
  })
  it('reads ACH lines', () => {
    expect(n('PECO ENERGY COMP DES:BILLPAY ID:PECO ENERGY COM INDN: CO WEB').merchant).toBe('PECO ENERGY COMP')
  })
  it('reads Zelle payees and card payments', () => {
    expect(n('Zelle payment to EXPRESS TRUCK REPAIR INC for "Unit 101 invoice 24050"; Conf# q02ukqo7u').merchant).toBe('EXPRESS TRUCK REPAIR INC')
    expect(n('Zelle payment to for " "; Conf# abc').merchant).toBeNull()
    expect(n('Online Banking payment to CRD 5010 Confirmation# ••••••4234').merchant).toBe('Credit card ••5010')
  })
  it('reads plain card lines from other banks', () => {
    expect(n('SHELL OIL 57444 LEVITTOWN PA').merchant).toBe('SHELL OIL')
    expect(n('SPOTIFY USA 877-778-1161 NY').merchant).toBe('SPOTIFY USA')
    expect(n('PURCHASE INTEREST CHARGE').merchant).toBeNull()
  })
  it('strips Amazon order codes and store numbers', () => {
    expect(n('PURCHASE 0104 AMAZON MKTPL*IC6FT4DV3 Amzn.com/billWA').merchant).toBe('AMAZON MKTPL')
    expect(n('TJMAXX #0262 01/17 #000331221 MOBILE PURCHASE TJMAXX #0262 LANGHORNE PA').merchant).toBe('TJMAXX')
    expect(n('PURCHASE REFUND 0102 AMAZON MKTPLACE PMTS Amzn.com/billWA 74692166002102746621316 CKCD 5942').mcc).toBe('5942')
  })
})
