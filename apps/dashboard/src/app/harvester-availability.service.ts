import { Injectable, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, map, of, switchMap, timeout, timer } from 'rxjs';

import { OperatorApi } from './features/operator/api';
import type { HarvesterConnectionState } from './harvester-availability';

const HARVESTER_STATUS_TIMEOUT_MS = 3_000;
const HARVESTER_STATUS_POLL_INTERVAL_MS = 15_000;

@Injectable({ providedIn: 'root' })
export class HarvesterAvailabilityService {
  private readonly api = inject(OperatorApi);
  readonly state = signal<HarvesterConnectionState>('checking');

  constructor() {
    timer(0, HARVESTER_STATUS_POLL_INTERVAL_MS).pipe(
      switchMap(() => this.api.getStatus().pipe(
        timeout({ first: HARVESTER_STATUS_TIMEOUT_MS }),
        map((response) => response?.ok === true ? 'available' as const : 'unavailable' as const),
        catchError(() => of('unavailable' as const)),
      )),
      takeUntilDestroyed(),
    ).subscribe((state) => this.state.set(state));
  }
}
