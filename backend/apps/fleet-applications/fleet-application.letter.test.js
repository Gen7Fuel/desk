const { buildLetter, money, stationName } = require('./fleet-application.letter')
const { readZip } = require('./fleet-application.zip')
const { fullCardNumber } = require('./fleet-application.approval')

const details = {
  customer: 'Example & Sons <Ltd>',
  station: 'Springfield Station',
  creditLimit: 25000,
  cards: [
    { number: '7776890000001901', driverName: 'Jane Example', vehicle: 'AB1234', makeModel: 'Ford F150' },
    { number: '7776890000021902', driverName: 'Driver #2', vehicle: '', makeModel: '' },
  ],
}
const read = (buffer) => readZip(buffer).find((e) => e.name === 'word/document.xml').data.toString('utf8')
const plain = (xml) => xml.replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '')

describe('welcome letter', () => {
  it('fills in the customer, station, limit and one row per card with its PIN', () => {
    const text = plain(read(buildLetter(details)))
    expect(text).toContain('Dear Example &amp; Sons &lt;Ltd&gt;,')
    expect(text).toContain('with Springfield Station has been approved')
    expect(text).toContain('$25,000.00')
    expect(text).toContain('777689000000-1901')
    expect(text).toContain('777689000002-1902')
    expect(text).toContain('AB1234')
    expect(text).not.toContain('{{')
    expect(text).toMatch(/Ford F150\n1901/)
  })

  it('leaves out the credit limit line when there is no limit', () => {
    const text = plain(read(buildLetter({ ...details, creditLimit: null })))
    expect(text).not.toContain('Credit Limit')
    expect(text).toContain('Weekly Billing Cycle')
  })

  it('keeps every other part of the Word file', () => {
    const names = readZip(buildLetter(details)).map((e) => e.name)
    expect(names).toContain('[Content_Types].xml')
    expect(names).toContain('word/header1.xml')
  })

  it('has no sample customer data in the template', () => {
    expect(plain(read(buildLetter(details)))).not.toMatch(/Way Key|777689000000-183/)
  })

  it('formats money and station names', () => {
    expect(money(5000)).toBe('$5,000.00')
    expect(money(null)).toBe('')
    expect(stationName(' We Wai Kai station ')).toBe('We Wai Kai')
  })

  it('completes a card number from its last digits', () => {
    expect(fullCardNumber('1234')).toBe('7776890000001234')
    expect(fullCardNumber('12345')).toBe('7776890000012345')
    expect(fullCardNumber('123')).toBeNull()
    expect(fullCardNumber('12a4')).toBeNull()
  })
})
