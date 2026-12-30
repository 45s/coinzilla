import { provideHttpClient } from '@angular/common/http';
import { ApplicationConfig } from '@angular/core';
import { provideRouter } from '@angular/router';

import { SYSTEM_UI_ROUTES } from './app-routing';

export const appConfig: ApplicationConfig = {
  providers: [provideHttpClient(), provideRouter(SYSTEM_UI_ROUTES)],
};
