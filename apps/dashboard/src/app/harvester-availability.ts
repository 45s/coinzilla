export type HarvesterConnectionState = 'checking' | 'available' | 'unavailable';

export type HarvesterDependentPage =
  | 'bots'
  | 'operator'
  | 'scenario-runner'
  | 'markets'
  | 'trading'
  | 'trading-demo'
  | 'orders'
  | 'open-orders'
  | 'exchanges'
  | 'fills'
  | 'commissions'
  | 'ledger'
  | 'youtube-manager';

export function shouldShowHarvesterNavigation(state: HarvesterConnectionState): boolean {
  return state === 'available';
}

export function isHarvesterDependentPage(page: string): page is HarvesterDependentPage {
  return [
    'bots',
    'operator',
    'scenario-runner',
    'markets',
    'trading',
    'trading-demo',
    'orders',
    'open-orders',
    'exchanges',
    'fills',
    'commissions',
    'ledger',
    'youtube-manager',
  ].includes(page);
}
