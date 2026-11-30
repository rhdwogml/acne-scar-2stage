import { Capacitor } from '@capacitor/core';

export function serviceUrl(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error('서비스 경로는 /로 시작해야 합니다.');
  }
  if (!Capacitor.isNativePlatform()) {
    return new URL(path.slice(1), new URL(import.meta.env.BASE_URL, location.href)).href;
  }

  const configured = import.meta.env.VITE_SERVICE_ORIGIN;
  if (!configured) throw new Error('앱의 서비스 주소가 설정되지 않았습니다.');
  const origin = new URL(configured);
  if (origin.protocol !== 'https:' || origin.username || origin.password
    || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('앱의 서비스 주소에는 HTTPS 원점만 지정해 주세요.');
  }
  return new URL(path, origin.origin).href;
}
