<script lang="ts">
  import { untrack } from 'svelte';
  import BellIcon from '@lucide/svelte/icons/bell';
  import * as Popover from '$lib/components/ui/popover';
  import { buttonVariants } from '$lib/components/ui/button';
  import { HREF_NOTIFIKASI, pantauNotifikasi, type Pemberitahuan } from '$lib/firebase/notifikasi';
  import { currentUser } from '$lib/stores/auth.store';
  import {
    loadNotificationSettings,
    NOTIFICATION_DEFINITIONS,
    sendBrowserNotification,
    versiPengaturanNotifikasi,
  } from '$lib/stores/notification.store';

  let { boleh }: { boleh: (href: string) => boolean } = $props();

  const MAKS = 30;
  const SEHARI = 24 * 60 * 60 * 1000;

  let daftar = $state<Pemberitahuan[]>([]);
  let dilihat = $state(0);
  let open = $state(false);
  let tampil = $state(false);

  const uid = $derived($currentUser?.uid);
  const baru = $derived(daftar.filter((p) => p.waktu.getTime() > dilihat).length);
  const kunciDilihat = (id: string) => `zarqa_notif_dilihat:${id}`;

  function mulai(id: string) {
    const settings = loadNotificationSettings(id);
    const aktif = NOTIFICATION_DEFINITIONS.map((n) => n.id).filter((n) => settings.items[n] && boleh(HREF_NOTIFIKASI[n]));
    daftar = [];
    tampil = settings.enabled && settings.inApp && aktif.length > 0;
    if (!settings.enabled || (!settings.inApp && !settings.browser) || aktif.length === 0) return;

    dilihat = Number(localStorage.getItem(kunciDilihat(id))) || 0;
    return pantauNotifikasi(aktif, new Date(Math.max(dilihat, Date.now() - SEHARI)), (p, langsung) => {
      if (daftar.some((ada) => ada.id === p.id)) return;
      daftar = [p, ...daftar].sort((a, b) => b.waktu.getTime() - a.waktu.getTime()).slice(0, MAKS);
      if (langsung && settings.browser) sendBrowserNotification(p.judul, p.isi, p.id);
    });
  }

  $effect(() => {
    $versiPengaturanNotifikasi;
    const id = uid;
    if (id) return untrack(() => mulai(id));
  });

  // Ditandai saat ditutup, supaya tanda "baru" masih terlihat selama daftar dibaca.
  function saatBukaTutup(terbuka: boolean) {
    if (terbuka || !uid) return;
    dilihat = Date.now();
    localStorage.setItem(kunciDilihat(uid), String(dilihat));
  }

  const waktuTeks = (d: Date) =>
    d.toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
</script>

{#if tampil}
  <Popover.Root bind:open onOpenChange={saatBukaTutup}>
    <Popover.Trigger
      class={`${buttonVariants({ variant: 'ghost', size: 'icon' })} relative ms-auto`}
      aria-label={baru ? `Notifikasi, ${baru} baru` : 'Notifikasi'}
    >
      <BellIcon class="h-4 w-4" />
      {#if baru}
        <span class="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-semibold tabular-nums text-white">{baru}</span>
      {/if}
    </Popover.Trigger>
    <Popover.Content align="end" class="w-80 max-w-[calc(100vw-2rem)] p-0">
      <p class="border-b border-gray-100 px-4 py-3 text-sm font-semibold text-gray-900">Notifikasi</p>
      {#if daftar.length === 0}
        <p class="px-4 py-6 text-center text-sm text-gray-500">Belum ada yang baru.</p>
      {:else}
        <ul class="max-h-96 divide-y divide-gray-100 overflow-y-auto">
          {#each daftar as p (p.id)}
            <li>
              <a href={p.href} onclick={() => { open = false; saatBukaTutup(false); }} class="block px-4 py-3 hover:bg-gray-50">
                <span class="flex items-baseline justify-between gap-3">
                  <span class={`text-sm text-gray-900 ${p.waktu.getTime() > dilihat ? 'font-semibold' : ''}`}>{p.judul}</span>
                  <span class="shrink-0 text-xs text-gray-500">{waktuTeks(p.waktu)}</span>
                </span>
                <span class="mt-0.5 block text-xs text-gray-500">{p.isi}</span>
              </a>
            </li>
          {/each}
        </ul>
      {/if}
      <a href="/pengaturan/notifikasi" onclick={() => { open = false; saatBukaTutup(false); }} class="block border-t border-gray-100 px-4 py-2.5 text-center text-xs font-medium text-blue-700 hover:bg-gray-50">Atur notifikasi</a>
    </Popover.Content>
  </Popover.Root>
{/if}
