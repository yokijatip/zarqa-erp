<script lang="ts">
  // Meja scan: menerima ketikan scanner, memproses berurutan, dan menampilkan hasilnya.
  import { onMount, type Snippet } from "svelte";
  import type { BarisScan } from "$lib/scan/keluar";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import CheckIcon from "@lucide/svelte/icons/circle-check";
  import XIcon from "@lucide/svelte/icons/circle-x";
  import ScanIcon from "@lucide/svelte/icons/scan-barcode";

  type Hasil = Omit<BarisScan, "id" | "waktu" | "kode" | "status"> & {
    /** Baris yang digantikan hasil ini (baju saja menjadi set). */
    ganti?: string;
  };

  let {
    nama,
    proses,
    batalkan,
    jenisKode,
    hitung = () => true,
    labelJumlah = "Hari ini di komputer ini",
    atas,
  }: {
    /** Kunci penyimpanan riwayat scan di komputer ini. */
    nama: string;
    proses: (kode: string, rows: BarisScan[]) => Promise<Hasil>;
    batalkan: (row: BarisScan) => Promise<void>;
    /** Jenis barang untuk scan yang gagal, kalau kodenya dikenal. */
    jenisKode: (kode: string) => Promise<BarisScan["jenis"]>;
    hitung?: (row: BarisScan) => boolean;
    labelJumlah?: string;
    atas?: Snippet;
  } = $props();

  const TAMPIL = 50;
  const BATAS_LAMBAT_MS = 6_000;

  let rows = $state.raw<BarisScan[]>([]);
  let teks = $state("");
  let menunggu = $state(0);
  let lambat = $state(false);
  let membatalkan = $state.raw<string[]>([]);
  let dicentang = $state.raw<string[]>([]);
  let input = $state<HTMLInputElement | null>(null);
  let kunci = "";
  let antrean: Promise<void> = Promise.resolve();
  let audio: AudioContext | undefined;

  const terakhir = $derived(rows[0]);
  const jumlah = $derived(rows.filter((r) => r.status === "ok" && hitung(r)).length);

  const bisaBatal = $derived(rows.slice(0, TAMPIL).filter((r) => r.status === "ok"));
  const dipilih = $derived(bisaBatal.filter((r) => dicentang.includes(r.id)));

  onMount(() => {
    // shortcut: riwayat scan hanya di komputer ini; pindah ke Firestore kalau meja scan lebih dari satu.
    const awalan = `zarqa-${nama}-`;
    kunci = awalan + new Date().toLocaleDateString("en-CA");
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith(awalan) && k !== kunci) localStorage.removeItem(k);
    }
    try {
      rows = JSON.parse(localStorage.getItem(kunci) ?? "[]");
    } catch {
      rows = [];
    }
    fokus();
  });

  export function fokus(opsi?: FocusOptions) {
    input?.focus(opsi);
  }

  function simpan(baru: BarisScan[]) {
    rows = baru;
    try {
      localStorage.setItem(kunci, JSON.stringify(baru));
    } catch {
      // Penyimpanan penuh/diblokir: scan tetap tercatat di server, hanya daftar ini yang hilang saat reload.
    }
  }

  // Staff melihat barang, bukan layar: gagal harus terdengar beda dari berhasil.
  function bunyi(ok: boolean) {
    audio ??= new AudioContext();
    void audio.resume();
    const nada = ok ? [[1200, 0, 0.09]] : [[220, 0, 0.22], [180, 0.28, 0.35]];
    for (const [hz, mulai, lama] of nada) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = ok ? "sine" : "square";
      osc.frequency.value = hz;
      gain.gain.value = 0.2;
      osc.connect(gain).connect(audio.destination);
      osc.start(audio.currentTime + mulai);
      osc.stop(audio.currentTime + mulai + lama);
    }
  }

  // Scanner lebih cepat dari server, jadi scan diantrekan supaya tidak ada yang terlewat.
  function antre(kerja: () => Promise<void>) {
    menunggu++;
    antrean = antrean.then(async () => {
      const timer = setTimeout(() => { lambat = true; bunyi(false); }, BATAS_LAMBAT_MS);
      try {
        await kerja();
      } finally {
        clearTimeout(timer);
        lambat = false;
        menunggu--;
      }
    });
  }

  // Firestore menunggu tanpa batas saat offline, jadi ditolak di depan.
  function pastikanOnline() {
    if (!navigator.onLine) throw new Error("Internet terputus. Scan ini TIDAK tercatat, ulangi setelah tersambung.");
  }

  function terima(event: SubmitEvent) {
    event.preventDefault();
    const kode = teks.trim().toUpperCase();
    teks = "";
    if (!kode) return;
    antre(async () => {
      // Bukan crypto.randomUUID: tidak tersedia saat dibuka lewat http://IP di jaringan lokal.
      const dasar = { id: `${Date.now()}-${Math.random()}`, waktu: Date.now(), kode };
      try {
        pastikanOnline();
        const { ganti, ...hasil } = await proses(kode, rows);
        simpan([{ ...dasar, ...hasil, status: "ok" }, ...rows.filter((r) => r.id !== ganti)]);
        bunyi(true);
      } catch (error) {
        const jenis = navigator.onLine ? await jenisKode(kode).catch(() => undefined) : undefined;
        simpan([{ ...dasar, jenis, status: "gagal", judul: kode, detail: pesan(error) }, ...rows]);
        bunyi(false);
      }
    });
  }

  function pesan(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  let galatBatal = $state.raw<string[]>([]);
  function batal(daftar: BarisScan[]) {
    membatalkan = daftar.map((r) => r.id);
    galatBatal = [];
    // Satu antrean per baris, supaya peringatan koneksi lambat dihitung per scan.
    for (const row of daftar) antre(async () => {
      try {
        pastikanOnline();
        await batalkan(row);
        simpan(rows.map((r) => (r.id === row.id ? { ...r, status: "batal" } : r)));
      } catch (error) {
        galatBatal = [...galatBatal, `${jam(row.waktu)} ${row.judul}: ${pesan(error)}`];
        bunyi(false);
      } finally {
        membatalkan = membatalkan.filter((id) => id !== row.id);
      }
    });
    // Daftar ada di bawah kolom scan: jangan gulir halaman ke atas.
    fokus({ preventScroll: true });
  }

  // Scan saat fokus ada di tombol: arahkan ke kolom scan, supaya Enter dari scanner
  // tidak menekan tombol itu (mis. Batalkan) sekali lagi.
  function arahkan(event: KeyboardEvent) {
    if (event.key.length !== 1 || event.key === " " || event.ctrlKey || event.metaKey || event.altKey) return;
    if ((event.target instanceof HTMLInputElement && event.target.type !== "checkbox") || event.target instanceof HTMLTextAreaElement) return;
    fokus();
  }

  const jam = (ms: number) => new Date(ms).toLocaleTimeString("id-ID");
</script>

<svelte:window
  onkeydown={arahkan}
  onbeforeunload={(event) => { if (menunggu > 0) event.preventDefault(); }}
/>

{@render atas?.()}

<div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
  <section class="zq-card p-5">
    <form onsubmit={terima}>
      <label class="zq-label" for="kode-scan">Scan barcode</label>
      <div class="relative mt-2">
        <ScanIcon class="pointer-events-none absolute top-1/2 left-3 h-5 w-5 -translate-y-1/2 text-[var(--zq-indigo-mid)]" />
        <Input id="kode-scan" bind:ref={input} bind:value={teks} class="h-12 pl-11 text-lg" placeholder="Arahkan scanner ke label" autocomplete="off" spellcheck={false} />
      </div>
    </form>

    <div class="mt-4 min-h-28" aria-live="assertive" data-testid="hasil-scan">
      {#if lambat}
        <p class="zq-notice-bad p-4 text-base font-semibold">Koneksi lambat, scan belum tersimpan. Berhenti scan dan tunggu sampai muncul hasilnya.</p>
      {:else if menunggu > 0 && membatalkan.length === 0}
        <p class="zq-soft py-8 text-center text-sm">Menyimpan{menunggu > 1 ? ` (${menunggu} scan menunggu)` : ""}...</p>
      {:else if terakhir}
        <div class="flex items-start gap-3 rounded-lg p-4 {terakhir.status === 'gagal' ? 'zq-notice-bad' : 'bg-[var(--zq-ground)]'}">
          {#if terakhir.status === "gagal"}<XIcon class="mt-0.5 h-8 w-8 shrink-0" />{:else}<CheckIcon class="mt-0.5 h-8 w-8 shrink-0 {terakhir.status === 'ok' ? 'zq-good' : 'zq-soft'}" />{/if}
          <div class="min-w-0">
            <p class="text-2xl font-bold break-words">{terakhir.judul}</p>
            <p class="mt-1 text-base">{terakhir.status === "batal" ? "Dibatalkan" : terakhir.detail}</p>
          </div>
        </div>
      {:else}
        <p class="zq-soft py-8 text-center text-sm">Belum ada scan hari ini.</p>
      {/if}
    </div>
  </section>

  <section class="zq-card-indigo flex flex-col justify-center p-5">
    <p class="text-sm font-medium text-white/75">{labelJumlah}</p>
    <p class="zq-figure mt-2 text-5xl" data-testid="jumlah-scan">{jumlah.toLocaleString("id-ID")}</p>
    <p class="mt-1 text-sm text-white/75">pcs</p>
  </section>
</div>

{#if galatBatal.length > 0}
  <div class="zq-notice-bad mt-4 px-4 py-3 text-sm" role="alert">
    {#each galatBatal as galat}<p>{galat}</p>{/each}
  </div>
{/if}

{#if rows.length > 0}
  <section class="zq-card mt-4 overflow-hidden {dipilih.length > 0 ? 'mb-20' : ''}">
    <div class="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--zq-line)] px-5 py-3">
      <h2 class="text-base font-semibold">Scan terakhir</h2>
      {#if bisaBatal.length > 0}
        <label class="flex cursor-pointer items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            class="h-4 w-4 accent-[var(--zq-indigo)]"
            disabled={menunggu > 0}
            checked={dipilih.length === bisaBatal.length}
            indeterminate={dipilih.length > 0 && dipilih.length < bisaBatal.length}
            onchange={(e) => (dicentang = e.currentTarget.checked ? bisaBatal.map((r) => r.id) : [])}
          />
          Pilih semua ({bisaBatal.length})
        </label>
      {/if}
    </div>
    <ul class="divide-y divide-[var(--zq-line)]" data-testid="daftar-scan">
      {#each rows.slice(0, TAMPIL) as row (row.id)}
        <li class="flex items-center gap-3 px-5 py-2.5 text-sm">
          {#if row.status === "ok"}
            <input
              type="checkbox"
              class="h-4 w-4 shrink-0 cursor-pointer accent-[var(--zq-indigo)]"
              aria-label={`Pilih ${row.judul} ${jam(row.waktu)}`}
              disabled={menunggu > 0}
              checked={dicentang.includes(row.id)}
              onchange={(e) => (dicentang = e.currentTarget.checked ? [...dicentang, row.id] : dicentang.filter((id) => id !== row.id))}
            />
          {:else}
            <span class="w-4 shrink-0"></span>
          {/if}
          <span class="zq-soft w-16 shrink-0 tabular-nums">{jam(row.waktu)}</span>
          <span class="h-3 w-3 shrink-0 rounded-full border border-[var(--zq-line)]" style:background-color={row.hex}></span>
          <div class="min-w-0 flex-1">
            <p class="truncate font-medium {row.status === 'batal' ? 'line-through opacity-60' : ''}">{row.judul}</p>
            <p class="truncate text-xs {row.status === 'gagal' ? 'zq-bad' : 'zq-soft'}">{row.status === "batal" ? "Dibatalkan" : row.detail}</p>
          </div>
          {#if row.status === "ok"}
            <Button variant="outline" size="sm" disabled={menunggu > 0} onclick={() => batal([row])}>
              {membatalkan.includes(row.id) ? "Membatalkan..." : "Batalkan"}
            </Button>
          {/if}
        </li>
      {/each}
    </ul>
    {#if rows.length > TAMPIL}<p class="zq-soft border-t border-[var(--zq-line)] px-5 py-2.5 text-xs">Menampilkan {TAMPIL} scan terakhir dari {rows.length}.</p>{/if}
  </section>
{/if}

{#if dipilih.length > 0}
  <div class="zq-card fixed right-6 bottom-6 z-20 flex items-center gap-2 p-3 shadow-lg" role="group" aria-label="Scan yang dipilih">
    <Button variant="ghost" disabled={menunggu > 0} onclick={() => { dicentang = []; fokus({ preventScroll: true }); }}>Kosongkan pilihan</Button>
    <Button disabled={menunggu > 0} onclick={() => batal(dipilih)}>
      {membatalkan.length > 0 ? `Membatalkan, sisa ${membatalkan.length}...` : `Batalkan ${dipilih.length} scan`}
    </Button>
  </div>
{/if}
