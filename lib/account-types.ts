export const ASSET_TYPES = ['Cash', 'Investments', 'Real Estate', 'Valuables', 'Other Assets']
export const LIABILITY_TYPES = ['Credit Card', 'Mortgage', 'Loans', 'Vehicles', 'Other Liabilities']

export const accountSubtypes: { [key: string]: string[] } = {
  'Cash': ['Checking', 'Savings', 'CD', 'Money Market', 'Cash'],
  'Investments': ['Brokerage (Taxable)', 'First Home Savings Account (FHSA)', 'Tax-Free Savings Account (TFSA)', 'Registered Retirement Savings Plan (RRSP)'],
  'Real Estate': ['Primary Home', 'Secondary Home', 'Investment Property', 'Commercial Property'],
  'Vehicles': ['Car', 'Motorcycle', 'Boat', 'RV', 'Other'],
  'Valuables': ['Jewelry', 'Art', 'Collectibles', 'Other'],
  'Other Assets': ['Other'],
  'Credit Card': ['Credit Card'],
  'Mortgage': ['Primary Home', 'Secondary Home', 'Investment Property'],
  'Loans': ['Student', 'Personal', 'Auto', 'Other'],
  'Other Liabilities': ['Other'],
}
