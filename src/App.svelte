<script lang="ts">
  import { onMount } from "svelte";
  import { Router, Route } from "svelte-routing";

  import Update from "./routes/Update.svelte";
  import Login from "./routes/Login.svelte";
  import Scoreboard from "./routes/Scoreboard.svelte";
  import Commentators from "./routes/Commentators.svelte";
  import StreamQueue from "./routes/StreamQueue.svelte";
  import Manager from "./routes/Manager.svelte";

  import { getToken } from "./utils/tokenService";

  let loggedIn: boolean | null = null;
  let url: string = "";

  export const setLogin = (): void => {
    loggedIn = true;
  };

  onMount(() => {
    loggedIn = !!getToken();
  });
</script>

<Router {url}>
  <main>
    {#if loggedIn}
      <Route path="/">
        <Update />
      </Route>

      <Route path="/manager">
        <Manager />
      </Route>
    {:else}
      <Route path="/">
        <Login {setLogin} />
      </Route>
    {/if}

    <Route path="/scoreboard/:id" let:params>
      <Scoreboard id={params.id} />
    </Route>

    <Route path="/commentators/:id" let:params>
      <Commentators id={params.id} />
    </Route>

    <Route path="/queue/:stream" let:params>
      <StreamQueue stream={params.stream} />
    </Route>
  </main>
</Router>
