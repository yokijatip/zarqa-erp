<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { onMount } from "svelte";

  // Tidak ada halaman detail terpisah: arahkan ke form edit.
  onMount(() => void goto(`/model-baju/${page.params.id}/edit`, { replaceState: true }));
</script>
