import { base44 } from '@/api/base44Client';

// The password from the admin sign-in travels with every admin call; the
// sessionStorage flag only decides which screen to show.
export const adminPassword = () => sessionStorage.getItem('lab_admin_password') || '';

export async function adminCall(functionName, payload = {}) {
  try {
    const res = await base44.functions.invoke(functionName, { ...payload, admin_password: adminPassword() });
    const data = res.data || {};
    if (data.error) throw new Error(data.error);
    return data;
  } catch (e) {
    throw new Error(e?.response?.data?.error || e?.message || 'שגיאת שרת');
  }
}