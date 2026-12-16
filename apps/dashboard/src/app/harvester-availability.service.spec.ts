import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HarvesterAvailabilityService } from './harvester-availability.service';

const STATUS_URL = 'http://127.0.0.1:4201/api/v1/trading/operator/status';

describe('HarvesterAvailabilityService', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
  });

  it('starts checking, marks a valid status envelope available, and recovers after an outage', async () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const service = TestBed.inject(HarvesterAvailabilityService);
    const http = TestBed.inject(HttpTestingController);

    expect(service.state(), 'the monitor must not assume Harvester is reachable before its first response').toBe('checking');
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne(STATUS_URL).flush({ ok: true, data: {} });
    expect(service.state(), 'an authoritative successful status envelope proves API reachability').toBe('available');

    await vi.advanceTimersByTimeAsync(15_000);
    http.expectOne(STATUS_URL).error(new ProgressEvent('error'));
    expect(service.state(), 'a failed subsequent probe must mark the API unavailable').toBe('unavailable');

    await vi.advanceTimersByTimeAsync(15_000);
    http.expectOne(STATUS_URL).flush({ ok: true, data: {} });
    expect(service.state(), 'a successful later probe must restore API availability').toBe('available');
  });

  it('bounds each status request with a timeout and releases its polling timer on injector teardown', async () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const service = TestBed.inject(HarvesterAvailabilityService);
    const http = TestBed.inject(HttpTestingController);

    await vi.advanceTimersByTimeAsync(0);
    const request = http.expectOne(STATUS_URL);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(service.state(), 'a status request that exceeds the bounded deadline must be treated as unavailable').toBe('unavailable');
    expect(request.cancelled, 'the timeout must unsubscribe and cancel the stalled HTTP request').toBe(true);

    TestBed.resetTestingModule();
    await vi.advanceTimersByTimeAsync(30_000);
    http.verify({ ignoreCancelled: true });
  });
});
