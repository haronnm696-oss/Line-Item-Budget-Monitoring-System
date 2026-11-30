import client from './client';
import { ENDPOINTS } from './endpoints';
import { performWrite } from '../lib/apiResult';

/** Upload the cropped photo (a JPEG blob). Resolves with { user }. */
export function uploadAvatar(blob) {
  const form = new FormData();
  form.append('avatar', blob, 'avatar.jpg');
  return performWrite(() => client.post(ENDPOINTS.profileAvatar, form));
}

/** Change password: { current_password, password, password_confirmation }. Resolves with { message }. */
export function changePassword(form) {
  return performWrite(() => client.post(ENDPOINTS.profilePassword, {
    current_password: form.current_password,
    password: form.password,
    password_confirmation: form.password_confirmation,
  }));
}

/** Remove the photo. Resolves with { user }. */
export function removeAvatar() {
  return performWrite(() => client.delete(ENDPOINTS.profileAvatar));
}
