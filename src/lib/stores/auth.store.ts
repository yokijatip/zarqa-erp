// src/lib/stores/auth.store.ts
import { writable, derived } from 'svelte/store';
import { onAuthChange, getUserProfile, logout } from '$lib/firebase/auth';
import { alasanAksesDitolak } from '$lib/akses-akun';
import type { UserProfile, UserRole } from '$lib/types';

// Store utama user
export const currentUser = writable<UserProfile | null>(null);
export const authLoading = writable<boolean>(true);

function isSuperUser(role?: UserRole | null): boolean {
  return role === 'owner' || role === 'developer';
}

// Derived: apakah sudah login
export const isLoggedIn = derived(currentUser, ($user) => $user !== null);

// Derived: role user saat ini
export const userRole = derived(currentUser, ($user): UserRole | null => $user?.role ?? null);

// Harga dan tarif produksi adalah informasi internal pemilik. Developer adalah
// super user (semua modul), jadi ikut bisa melihat dan mengisinya.
export const isOwner = derived(currentUser, ($user) => isSuperUser($user?.role));

// Derived: apakah user adalah admin web
export const isAdmin = derived(
  currentUser,
  ($user) =>
    $user?.role === 'admin_gudang' ||
    $user?.role === 'admin_hr' ||
    $user?.role === 'admin_keuangan' ||
    isSuperUser($user?.role)
);

// Derived: akses modul Gudang (admin_gudang / owner / developer)
export const isGudangAccess = derived(
  currentUser,
  ($user) =>
    $user?.role === 'admin_gudang' ||
    isSuperUser($user?.role)
);

// Derived: akses modul produksi per divisi + admin
export const isProduksiAccess = derived(
  currentUser,
  ($user) =>
    $user?.role === 'admin_gudang' ||
    $user?.role === 'kepala_cutting' ||
    $user?.role === 'kepala_jahit' ||
    $user?.role === 'kepala_steam' ||
    isSuperUser($user?.role)
);

// Derived: apakah user bisa melihat dan mengelola modul karyawan.
// Admin gudang membutuhkan akses operasional ke data dan penggajian karyawan.
export const isKaryawanManager = derived(
  currentUser,
  ($user) =>
    $user?.role === 'admin_gudang' ||
    $user?.role === 'admin_hr' ||
    isSuperUser($user?.role)
);

// Derived: owner atau developer (akses penuh)
export const isOwnerOrDev = derived(
  currentUser,
  ($user) => isSuperUser($user?.role)
);

// Inisialisasi listener auth — panggil sekali di root +layout.svelte
export function initAuthListener() {
  onAuthChange(async (firebaseUser) => {
    try {
      if (firebaseUser) {
        const profile = await getUserProfile(firebaseUser.uid);
        // Sesi lama juga diputus bila akunnya kemudian dinonaktifkan atau expired.
        if (profile && alasanAksesDitolak(profile)) {
          currentUser.set(null);
          await logout();
          return;
        }
        currentUser.set(profile);
      } else {
        currentUser.set(null);
      }
    } finally {
      authLoading.set(false);
    }
  });
}
