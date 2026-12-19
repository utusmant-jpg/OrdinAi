import {
  catchErrorInto,
  effect,
  fromPromise,
  LiveData,
  onComplete,
  onStart,
  Service,
} from '@toeverything/infra';
import { exhaustMap, tap } from 'rxjs';

import type { FetchService } from './fetch';
import type { ServerService } from './server';

export class CaptchaService extends Service {
  needCaptcha$ = this.serverService.server.features$.map(
    r => r?.captcha || false
  );
  provider$ = new LiveData<'turnstile' | undefined>(undefined);
  turnstile$ = new LiveData<{ siteKey: string; action: string } | undefined>(
    undefined
  );
  isLoading$ = new LiveData(false);
  verifyToken$ = new LiveData<string | undefined>(undefined);
  error$ = new LiveData<any | undefined>(undefined);

  constructor(
    private readonly serverService: ServerService,
    private readonly fetchService: FetchService,
  ) {
    super();
  }

  revalidate = effect(
    exhaustMap(() => {
      return fromPromise(async signal => {
        if (!this.needCaptcha$.value) {
          return {};
        }
        const res = await this.fetchService.fetch('/api/auth/captcha', {
          signal,
        });
        const data = (await res.json()) as {
          provider: unknown;
          siteKey?: string;
          action?: string;
        };
        if (data.provider === 'turnstile') {
          if (!data.siteKey || !data.action) {
            throw new Error('Invalid Turnstile configuration');
          }
          return {
            provider: 'turnstile' as const,
            turnstile: { siteKey: data.siteKey, action: data.action },
          };
        }
        throw new Error('Unsupported verification provider');
      }).pipe(
        tap(({ provider, turnstile }) => {
          this.provider$.next(provider);
          this.turnstile$.next(turnstile);
        }),
        catchErrorInto(this.error$),
        onStart(() => {
          this.error$.next(undefined);
          this.provider$.next(undefined);
          this.turnstile$.next(undefined);
          this.verifyToken$.next(undefined);
          this.isLoading$.next(true);
        }),
        onComplete(() => this.isLoading$.next(false))
      );
    })
  );
}
