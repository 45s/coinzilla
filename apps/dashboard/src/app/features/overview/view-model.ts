export interface OverviewServiceConnection {
  readonly state: string;
}

export function countConnectedServices(services: readonly OverviewServiceConnection[]): number {
  return services.filter((service) => service.state === 'connected').length;
}
