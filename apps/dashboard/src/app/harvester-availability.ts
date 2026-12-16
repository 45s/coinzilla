export type HarvesterConnectionState = 'checking' | 'available' | 'unavailable';

export type HarvesterDependentPage =
  | 'bots'
  | 'operator'
  | 'scenario-runner'
  | 'orders'
  | 'open-orders'
  | 'exchanges'
  | 'fills'
  | 'commissions'
  | 'ledger';

export function getHarvesterAvailability(
  state: HarvesterConnectionState,
): HarvesterConnectionState {
  return state;
}

export function shouldShowHarvesterNavigation(state: HarvesterConnectionState): boolean {
  return state === 'available';
}

export function isHarvesterDependentPage(page: string): page is HarvesterDependentPage {
  return [
    'bots',
    'operator',
    'scenario-runner',
    'orders',
    'open-orders',
    'exchanges',
    'fills',
    'commissions',
    'ledger',
  ].includes(page);
}
