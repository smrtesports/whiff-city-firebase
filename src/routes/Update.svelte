<script lang="ts">
  import axios from "axios";
  import {
    get,
    getDatabase,
    ref,
    set,
  } from "firebase/database";

  import { onMount } from "svelte";
  import { Link } from "svelte-routing";

  import { games, header } from "../utils/data";
  import { firebase } from "../utils/firebase";

  import {
    phaseGroupSetsQuery,
    streamQueueQuery,
    tournamentQuery,
  } from "../utils/gqlQueries";

  import {
    subscribeScoreboards,
    retrieveScoreboard,
    updateGameField,
    type PlayerSide,
    type EditablePlayerField,
    type EditableCommentatorField,
    type EditableGameField,
  } from "../utils/scoreboardService";

  import {
    loadBrowserMatch,
    updateTournamentUrl,
  } from "../utils/scoreboardActions";

  import {
    normalizeScore,
      captureScoreboardContext,
    sameScoreboardContext,
  } from "../utils/scoreboardState";

  import {
    readTextInput,
    readNumberInput,
    readCheckboxInput,
  } from "../utils/scoreboardInput";

  import {
    acquireBrowserOperation,
    releaseBrowserOperation,
    transferTournamentOwnership,
    markBrowserSubmission,
    confirmBrowserSubmission,
  } from "../utils/tournamentOwnership";

  import {
    effectiveTournamentOwner,
    assertBrowserOperation,
  } from "../utils/scoreboardState";

  import type {
    TournamentOwner,
  } from "../utils/types";

  import { ScoreboardSync } from "../utils/scoreboardSync";

  import type {
    Scoreboard,
    Commentator,
    GameInfo,
    Player,
    QueuedMatch,
    QueuedPlayer,
    ScoreboardsSimple,
    GrandFinalResetContext,
  } from "../utils/types";

  const db = getDatabase(firebase);

  const sides: PlayerSide[] = [0, 1];

  let players: Player[] = [];
  let commentators: Commentator[] = [];

  let scoreboardId = "";
  let scoreboards: ScoreboardsSimple[] = [];

  let gameInfo: GameInfo = {
    title: "sf6",
    round: "",
  };

  let isTeams = false;

  let tournamentUrl = "";
  let tournamentUrlDirty = false;

  let tournamentId = "";
  let currentSetId = "";
  let streamChannel = "";

  let queueBusy = false;
  let isTransitioning = false;
  let isLoading = false;

  let errMsg: string | null = null;

  let nextMatchHasTBD = false;
  let awaitingMatchLoad = false;

  let grandFinalResetContext:
    GrandFinalResetContext | null = null;

  let remoteScoreboard: Scoreboard | null = null;

  let currentStartGGSet: any | null = null;
  let forcedGrandFinalResetSet: any | null = null;

  let lastVisibleStreamSets: any[] = [];
  let queueOrderOverride: string[] = [];

  let queueOrderInitialized = false;

  let activeTournamentSlug = "";
  let lastLoadedGameId = "";

  let destroyed = false;

  let browserQueueLocked = true;
  let playerControlsLocked = true;
  let pendingSubmission = false;

  let reportInDoubt = false;

  let queueOperationId = "";

  let ownershipMode:
    TournamentOwner | null = null;

  let gameControlsLocked = true;

  const submittedSetIds = new Set<string>();

  const showError = (error: unknown): void => {
    if (destroyed) {
      return;
    }

    errMsg =
      error instanceof Error
        ? error.message
        : String(error);
  };

  const resetBrowserQueueState = (): void => {
    tournamentId = "";
    currentSetId = "";

    currentStartGGSet = null;
    forcedGrandFinalResetSet = null;

    lastVisibleStreamSets = [];
    queueOrderOverride = [];

    queueOrderInitialized = false;

    activeTournamentSlug = "";
    lastLoadedGameId = "";

    nextMatchHasTBD = false;
    awaitingMatchLoad = false;

    submittedSetIds.clear();
  };

  const browserOwnsQueue = (
    scoreboard: Scoreboard | null,
  ): boolean => {
    if (
      !scoreboard ||
      scoreboard.pendingSubmission ||
      scoreboard.queueManager ||
      effectiveTournamentOwner(scoreboard) !== "browser"
    ) {
      return false;
    }

    const operation =
      scoreboard.tournamentOperation;

    return (
      !operation ||
      (
        !!queueOperationId &&
        operation.id === queueOperationId &&
        operation.owner === "browser"
      )
    );
  };

  const canEditPlayers = (
    scoreboard: Scoreboard,
  ): boolean => {
    if (
      scoreboard.pendingSubmission ||
      (
        scoreboard.tournamentOperation &&
        scoreboard.tournamentOperation.owner !== "ruby"
      )
    ) {
      return false;
    }

    const owner =
      effectiveTournamentOwner(scoreboard);

    if (!owner) {
      return false;
    }

    if (owner !== "ruby") {
      return true;
    }

    const manager =
      scoreboard.queueManager;

    return Boolean(
      manager &&
      manager.status === "playing" &&
      manager.currentSetId &&
      manager.tournamentUrl ===
        scoreboard.startGGUri?.trim() &&
      manager.streamName ===
        scoreboard.streamUrl.trim(),
    );
  };

  // Read-only hydration.
  //
  // Nothing in this function schedules a write,
  // starts a queue operation, or calls Start.gg.

  const hydrateScoreboard = (
    scoreboard: Scoreboard | null,
  ): void => {
    if (destroyed) {
      return;
    }

    const previous = remoteScoreboard;

    remoteScoreboard = sync.getRemote();

    if (!scoreboard || !remoteScoreboard) {
      players = [];
      commentators = [];

      gameInfo = {
        title: "sf6",
        round: "",
      };

      isTeams = false;
      streamChannel = "";

      grandFinalResetContext = null;

      browserQueueLocked = true;
      playerControlsLocked = true;
      pendingSubmission = false;
      ownershipMode = null;
      gameControlsLocked = true;

      return;
    }

    const configurationChanged = Boolean(
      previous &&
      (
        previous.startGGUri !==
          remoteScoreboard.startGGUri ||
        previous.streamUrl !==
          remoteScoreboard.streamUrl
      ),
    );

    const ownershipChanged = Boolean(
      previous &&
      (
        effectiveTournamentOwner(previous) !==
          effectiveTournamentOwner(remoteScoreboard) ||
        previous.tournamentOwnership?.generation !==
          remoteScoreboard.tournamentOwnership?.generation
      ),
    );

    if (configurationChanged || ownershipChanged) {
      resetBrowserQueueState();
    }

    players = scoreboard.players;
    commentators = scoreboard.commentators;
    gameInfo = scoreboard.gameInfo;

    isTeams = scoreboard.isTeams;
    streamChannel = scoreboard.streamUrl;

    if (!tournamentUrlDirty) {
      tournamentUrl =
        scoreboard.startGGUri ?? "";
    }

    grandFinalResetContext =
      scoreboard.grandFinalResetContext ?? null;

    pendingSubmission = Boolean(
      remoteScoreboard.pendingSubmission,
    );

    ownershipMode =
      effectiveTournamentOwner(remoteScoreboard);

    gameControlsLocked =
      !ownershipMode ||
      ownershipMode === "ruby" ||
      pendingSubmission ||
      Boolean(remoteScoreboard.tournamentOperation);

    browserQueueLocked =
      !browserOwnsQueue(remoteScoreboard);

    playerControlsLocked =
      !canEditPlayers(remoteScoreboard);

    const manager = scoreboard.queueManager;

    if (browserQueueLocked && manager) {
      tournamentId =
        manager.tournamentId ?? "";

      currentSetId =
        manager.currentSetId ?? "";

      nextMatchHasTBD =
        manager.status === "waiting_entrants";

      awaitingMatchLoad = [
        "initializing",
        "waiting_entrants",
        "waiting_reset",
        "advancing",
        "empty",
      ].includes(manager.status);
    }

    if (grandFinalResetContext) {
      submittedSetIds.add(
        grandFinalResetContext.submittedSetId,
      );
    }
  };

  const sync = new ScoreboardSync(
    hydrateScoreboard,
    showError,
    3000,
  );

  // Operator input handlers.

  const editPlayer = (
    side: PlayerSide,
    field: EditablePlayerField,
    event: Event,
  ): void => {
    if (
      playerControlsLocked ||
      isTransitioning
    ) {
      return;
    }

    try {
      if (field === "seed") {
        sync.editPlayer(
          side,
          field,
          readNumberInput(event),
        );
      } else {
        sync.editPlayer(
          side,
          field,
          readTextInput(event),
        );
      }
    } catch (error) {
      showError(error);
    }
  };

  const editTeammate = (
    side: PlayerSide,
    index: number,
    event: Event,
  ): void => {
    if (
      playerControlsLocked ||
      isTransitioning
    ) {
      return;
    }

    try {
      sync.editTeammate(
        side,
        index,
        readTextInput(event),
      );
    } catch (error) {
      showError(error);
    }
  };

  const editCommentator = (
    side: PlayerSide,
    field: EditableCommentatorField,
    event: Event,
  ): void => {
    try {
      sync.editCommentator(
        side,
        field,
        readTextInput(event),
      );
    } catch (error) {
      showError(error);
    }
  };

  const editGame = (
    field: EditableGameField,
    event: Event,
  ): void => {
    if (
      gameControlsLocked ||
      isTransitioning
    ) {
      return;
    }

    try {
      sync.editGame(
        field,
        readTextInput(event),
      );
    } catch (error) {
      showError(error);
    }
  };

  const editTournamentUrl = (
    event: Event,
  ): void => {
    tournamentUrl = readTextInput(event);

    tournamentUrlDirty =
      tournamentUrl.trim() !==
      (remoteScoreboard?.startGGUri ?? "").trim();
  };

  const runPlayerOperation = async (
    operation: () => Promise<void>,
  ): Promise<void> => {
    if (
      playerControlsLocked ||
      isTransitioning
    ) {
      return;
    }

    try {
      await operation();
    } catch (error) {
      showError(error);
    }
  };

  const updateScore = (
    side: PlayerSide,
    operand: "+" | "-",
  ): void => {
    void runPlayerOperation(() =>
      operand === "+"
        ? sync.increment(side)
        : sync.decrement(side),
    );
  };

  const setScore = (
    side: PlayerSide,
    event: Event,
  ): void => {
    const score = readNumberInput(event);

    if (score === undefined) {
      const input =
        event.currentTarget as HTMLInputElement;

      input.value = String(
        players[side]?.score ?? 0,
      );

      return;
    }

    void runPlayerOperation(() =>
      sync.setScore(
        side,
        normalizeScore(score),
      ),
    );
  };

  const setLosers = (
    side: PlayerSide,
    event: Event,
  ): void => {
    const checked = readCheckboxInput(event);

    void runPlayerOperation(() =>
      sync.setLosers(side, checked),
    );
  };

  const clearScores = (
    event: Event,
  ): void => {
    event.preventDefault();

    void runPlayerOperation(() =>
      sync.clearScores(),
    );
  };

  const swapSides = (
    event: Event,
  ): void => {
    event.preventDefault();

    void runPlayerOperation(() =>
      sync.swapSides(),
    );
  };

  const rotateTeammates = (
    side: PlayerSide,
  ): void => {
    void runPlayerOperation(() =>
      sync.rotateTeammates(side),
    );
  };

  const eliminatePlayer = (
    side: PlayerSide,
  ): void => {
    void runPlayerOperation(() =>
      sync.rotateTeammates(side, true),
    );
  };

  const swapCommentatorSides = async (
    event: Event,
  ): Promise<void> => {
    event.preventDefault();

    try {
      await sync.swapCommentators();
    } catch (error) {
      showError(error);
    }
  };

  const flushEdits = async (
    event: Event,
  ): Promise<void> => {
    event.preventDefault();

    try {
      await sync.flush();
    } catch (error) {
      showError(error);
    }
  };

  const copyScene = (
    scene: string,
  ): void => {
    void navigator.clipboard.writeText(
      `${window.location.origin}/${scene}/${scoreboardId}`,
    ).catch(showError);
  };

  const openStreamQueue = (
    event: Event,
  ): void => {
    event.preventDefault();

    if (!streamChannel) {
      return;
    }

    window.open(
      `${window.location.origin}/queue/${streamChannel}`,
    );
  };

  // Browser tournament orchestration.

  const assertBrowserQueueAccess =
    async (): Promise<Scoreboard> => {
      if (
        destroyed ||
        !scoreboardId ||
        !queueOperationId
      ) {
        throw new Error(
          "Tournament management is unavailable " +
          "in the browser.",
        );
      }

      const selectedId = scoreboardId;

      const current = await retrieveScoreboard(
        selectedId,
      );

      if (
        destroyed ||
        selectedId !== scoreboardId ||
        !browserOwnsQueue(current)
      ) {
        throw new Error(
          "Tournament ownership or scoreboard " +
          "selection has changed.",
        );
      }

      assertBrowserOperation(
        current,
        queueOperationId,
      );

      if (
        current.streamUrl !== streamChannel ||
        current.startGGUri !==
          remoteScoreboard?.startGGUri
      ) {
        throw new Error(
          "Tournament configuration has changed. " +
          "Refresh before continuing.",
        );
      }

      return current;
    };

  const changeOwnership = async (
    event: Event,
  ): Promise<void> => {
    const select =
      event.currentTarget as HTMLSelectElement;

    const target =
      select.value as TournamentOwner;

    if (
      !scoreboardId ||
      queueBusy ||
      target === ownershipMode
    ) {
      return;
    }

    if (!window.confirm(
      "Transfer tournament management? " +
      "Only do this between matches.",
    )) {
      select.value = ownershipMode ?? "";
      return;
    }

    const selectedId = scoreboardId;

    queueBusy = true;
    isTransitioning = true;
    errMsg = null;

    try {
      await sync.flush();

      await sync.run(() =>
        transferTournamentOwnership(
          selectedId,
          target,
        ),
      );
    } catch (error) {
      showError(error);
      select.value = ownershipMode ?? "";
    } finally {
      queueBusy = false;
      isTransitioning = false;
    }
  };

  const runQueueOperation = async (
    operation: () => Promise<void>,
  ): Promise<void> => {
    if (
      destroyed ||
      queueBusy ||
      browserQueueLocked ||
      reportInDoubt
    ) {
      return;
    }

    const selectedId = scoreboardId;
    const operationId = crypto.randomUUID();

    let acquired = false;

    queueBusy = true;
    isLoading = true;
    isTransitioning = true;
    errMsg = null;

    try {
      await sync.flush();

      if (
        destroyed ||
        selectedId !== scoreboardId
      ) {
        return;
      }

      queueOperationId = operationId;

      await sync.run(async () => {
        const confirmed =
          await acquireBrowserOperation(
            selectedId,
            operationId,
          );

        acquired = true;

        return confirmed;
      });

      if (!acquired || destroyed) {
        return;
      }

      await assertBrowserQueueAccess();

      await operation();
    } catch (error) {
      showError(error);
    } finally {
      if (acquired && !reportInDoubt) {
        try {
          await releaseBrowserOperation(
            selectedId,
            operationId,
          );
        } catch (error) {
          showError(error);
        }
      }

      queueOperationId = "";

      browserQueueLocked =
        !browserOwnsQueue(remoteScoreboard);

      queueBusy = false;
      isLoading = false;
      isTransitioning = false;
    }
  };

  const startGGRequest = async (
    query: string,
    variables: Record<string, any>,
  ): Promise<any> => {
    const response = await axios.post(
      "https://api.start.gg/gql/alpha",

      {
        query,
        variables,
      },

      {
        headers: header,
        timeout: 15000,
      },
    );

    if (response.data?.errors?.length) {
      throw new Error(
        response.data.errors
          .map((error: any) => error.message)
          .join("; "),
      );
    }

    if (!response.data?.data) {
      throw new Error(
        "Start.gg returned no response data.",
      );
    }

    return response.data.data;
  };

  const getSetId = (
    setData: any,
  ): string => {
    return setData?.id?.toString() ?? "";
  };

  const getGameId = (
    setData: any,
  ): string => {
    return (
      setData?.event?.videogame?.id?.toString() ??
      ""
    );
  };

  const getPhaseGroupId = (
    setData: any,
  ): string => {
    return (
      setData?.phaseGroup?.id?.toString() ??
      ""
    );
  };

  const normalizeGameName = (
    name: string | null | undefined,
  ): string => {
    return (name ?? "")
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  };

  const resolveScoreboardGame = (
    setData: any,
  ): string => {
    const videogame =
      setData?.event?.videogame;

    const gameNames = [
      normalizeGameName(videogame?.name),
      normalizeGameName(videogame?.displayName),
    ].filter(Boolean);

    const matchedGame = games.find(
      (game) =>
        gameNames.includes(
          normalizeGameName(game.name),
        ),
    );

    if (matchedGame) {
      return matchedGame.data;
    }

    const aliases: Record<string, string> = {
      streetfighter6: "sf6",
      streetfighteriii3rdstrike: "sf33s",
      streetfighteriiithirdstrikefightforthefuture:
        "sf33s",
      superstreetfighter2turbo: "st",
      avatarlegends: "avatar",
      avatarlegendsthefightinggame: "avatar",
      marveltokonfightingsouls: "tokon",
      undernightinbirthii: "uni2",
    };

    for (const name of gameNames) {
      const gameKey = aliases[name];

      if (
        gameKey &&
        games.some(
          (game) => game.data === gameKey,
        )
      ) {
        return gameKey;
      }
    }

    return "sf33s";
  };

  const generateSlug = (): string => {
    return tournamentUrl
      .trim()
      .replace(
        /^https?:\/\/(?:www\.)?start\.gg\//i,
        "",
      )
      .replace(/\/+$/, "")
      .split("?")[0];
  };

  const normalizeRoundText = (
    roundText: string | null | undefined,
  ): string => {
    return (roundText ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  };

  const isGrandFinal = (
    setData: any,
  ): boolean => {
    const roundText = normalizeRoundText(
      setData?.fullRoundText,
    );

    return (
      roundText === "grandfinal" ||
      roundText === "grandfinals"
    );
  };

  const isGrandFinalReset = (
    setData: any,
  ): boolean => {
    const roundText = normalizeRoundText(
      setData?.fullRoundText,
    );

    return (
      roundText === "grandfinalreset" ||
      roundText === "grandfinalsreset"
    );
  };

  const getDisplayRound = (
    setData: any,
  ): string => {
    switch (
      normalizeRoundText(setData?.fullRoundText)
    ) {
      case "winnerssemifinal":
      case "winnerssemifinals":
      case "winnerssemis":
        return "Winners Semis";

      case "winnersfinal":
      case "winnersfinals":
        return "Winners Finals";

      case "losersquarterfinal":
      case "losersquarterfinals":
      case "losersquarters":
      case "losersqtrs":
        return "Losers Qtrs";

      case "loserssemifinal":
      case "loserssemifinals":
      case "loserssemis":
        return "Losers Semis";

      case "losersfinal":
      case "losersfinals":
        return "Losers Finals";

      case "grandfinal":
      case "grandfinals":
      case "grandfinalreset":
      case "grandfinalsreset":
        return "Grand Finals";

      default:
        return "Pools";
    }
  };

  const isCompletedSet = (
    setData: any,
  ): boolean => {
    return (
      Number(setData?.state) === 3 ||
      submittedSetIds.has(getSetId(setData))
    );
  };

  const isSetFullyPopulated = (
    setData: any,
  ): boolean => {
    return Boolean(
      Array.isArray(setData?.slots) &&
      setData.slots.length >= 2 &&
      setData.slots[0]?.entrant?.id != null &&
      setData.slots[1]?.entrant?.id != null,
    );
  };

  const isForcedReset = (
    setData: any,
  ): boolean => {
    return Boolean(
      forcedGrandFinalResetSet &&
      grandFinalResetContext &&
      getSetId(forcedGrandFinalResetSet) ===
        getSetId(setData),
    );
  };

  const dependsOnSet = (
    candidateSet: any,
    prerequisiteSetId: string,
  ): boolean => {
    if (!Array.isArray(candidateSet?.slots)) {
      return false;
    }

    const unresolvedSlots =
      candidateSet.slots.filter(
        (slot: any) => !slot?.entrant,
      );

    if (unresolvedSlots.length !== 1) {
      return false;
    }

    const unresolvedSlot =
      unresolvedSlots[0];

    return (
      unresolvedSlot?.prereqType?.toLowerCase() ===
        "set" &&
      unresolvedSlot?.prereqId?.toString() ===
        prerequisiteSetId
    );
  };

  const restoreQueueOrder =
    async (): Promise<void> => {
      if (queueOrderInitialized) {
        return;
      }

      const streamName = streamChannel.trim();

      if (!streamName) {
        throw new Error(
          "No stream channel is configured.",
        );
      }

      const snapshot = await get(
        ref(
          db,
          `/streamQueue/${streamName}`,
        ),
      );

      const value = snapshot.val();

      const storedQueue: QueuedMatch[] =
        value
          ? Array.isArray(value)
            ? value
            : Object.values(value)
          : [];

      queueOrderOverride = storedQueue
        .filter((match) => Boolean(match?.id))
        .map((match) => match.id.toString());

      queueOrderInitialized = true;
    };

  const applyQueueOrderOverride = (
    sets: any[],
  ): any[] => {
    const setsById = new Map<string, any>();

    sets.forEach((setData) => {
      const id = getSetId(setData);

      if (id && !isCompletedSet(setData)) {
        setsById.set(id, setData);
      }
    });

    const orderedSets: any[] = [];

    queueOrderOverride.forEach((setId) => {
      if (!setsById.has(setId)) {
        return;
      }

      orderedSets.push(
        setsById.get(setId),
      );

      setsById.delete(setId);
    });

    const newSets = Array.from(
      setsById.values(),
    );

    const activeGameId =
      getGameId(currentStartGGSet) ||
      lastLoadedGameId ||
      getGameId(orderedSets[0]) ||
      getGameId(newSets[0]);

    newSets.forEach((setData) => {
      const gameId = getGameId(setData);

      if (
        !activeGameId ||
        gameId !== activeGameId
      ) {
        orderedSets.push(setData);
        return;
      }

      let lastMatchingIndex = -1;

      orderedSets.forEach(
        (queuedSet, index) => {
          if (
            getGameId(queuedSet) ===
            activeGameId
          ) {
            lastMatchingIndex = index;
          }
        },
      );

      orderedSets.splice(
        lastMatchingIndex + 1,
        0,
        setData,
      );
    });

    return orderedSets;
  };

  const prioritizeGrandFinalReset = (
    sets: any[],
  ): any[] => {
    if (!forcedGrandFinalResetSet) {
      return sets;
    }

    const resetId = getSetId(
      forcedGrandFinalResetSet,
    );

    const refreshedReset = sets.find(
      (setData) =>
        getSetId(setData) === resetId,
    );

    if (refreshedReset) {
      forcedGrandFinalResetSet =
        refreshedReset;
    }

    return [
      forcedGrandFinalResetSet,

      ...sets.filter(
        (setData) =>
          getSetId(setData) !== resetId,
      ),
    ];
  };

  const getQueuedPlayer = (
    slot: any,
  ): QueuedPlayer => {
    const entrant = slot?.entrant;

    if (!entrant) {
      return {
        name: "",
        teamName: "",
        isResolved: false,
      };
    }

    const entrantName =
      entrant.name ?? "";

    return {
      name: entrantName.replace(
        /^.*\s\|\s/,
        "",
      ),

      teamName: entrantName.includes("|")
        ? entrantName
            .replace(/\s*\|\s*[^|]+$/, "")
            .replace(/\s*\|\s*/g, "")
            .trim()
        : "",

      isResolved: true,
    };
  };

  const getQueuedPlayerFromPlayer = (
    player: Player,
  ): QueuedPlayer => ({
    name: player.playerName,
    teamName: player.teamName,
    isResolved: true,
  });

  const makePlayer = (
    setData: any,
    index: PlayerSide,
  ): Player => {
    const entrant =
      setData.slots[index].entrant;

    const participant =
      entrant.participants?.[0];

    const user = participant?.user;

    const entrantName =
      entrant.name ?? "";

    const twitter =
      user?.authorizations?.find(
        (authorization: any) =>
          authorization.type === "TWITTER",
      )?.externalUsername ?? "";

    return {
      id: index + 1,

      playerName: entrantName.replace(
        /^.*\s\|\s/,
        "",
      ),

      teamName: entrantName.includes(" | ")
        ? entrantName
            .replace(/\|.*/, "")
            .trim()
        : "",

      score: 0,

      isLosersBracket:
        isGrandFinalReset(setData) ||
        (isGrandFinal(setData) && index === 1),

      startId: entrant.id.toString(),

      xHandle: twitter,
      pronouns: user?.genderPronoun ?? "",
      seed: entrant.initialSeedNum,
      teammates: [],
    };
  };

  const clonePlayersForGrandFinalReset = (
    currentPlayers: [Player, Player],
  ): [Player, Player] => [
    {
      ...currentPlayers[0],
      id: 1,
      score: 0,
      isLosersBracket: true,

      teammates:
        (currentPlayers[0].teammates ?? []).map(
          (teammate) => ({
            ...teammate,
          }),
        ),
    },
    {
      ...currentPlayers[1],
      id: 2,
      score: 0,
      isLosersBracket: true,

      teammates:
        (currentPlayers[1].teammates ?? []).map(
          (teammate) => ({
            ...teammate,
          }),
        ),
    },
  ];

  const fetchPhaseGroupSets = async (
    phaseGroupId: string,
  ): Promise<any[]> => {
    const data = await startGGRequest(
      phaseGroupSetsQuery,
      {
        phaseGroupId,
      },
    );

    const sets =
      data?.phaseGroup?.sets?.nodes;

    return Array.isArray(sets)
      ? sets
      : [];
  };

  const isValidGrandFinalReset = (
    setData: any,
    context: GrandFinalResetContext,
  ): boolean => {
    if (
      !getSetId(setData) ||
      !isGrandFinalReset(setData) ||
      isCompletedSet(setData) ||
      getPhaseGroupId(setData) !==
        context.phaseGroupId ||
      getSetId(setData) ===
        context.submittedSetId
    ) {
      return false;
    }

    const expectedEntrantIds = new Set(
      context.players.map(
        (player) =>
          player.startId.toString(),
      ),
    );

    const knownEntrantIds =
      (setData?.slots ?? [])
        .map(
          (slot: any) =>
            slot?.entrant?.id?.toString(),
        )
        .filter(Boolean);

    return knownEntrantIds.every(
      (entrantId: string) =>
        expectedEntrantIds.has(entrantId),
    );
  };

  const findGrandFinalResetSet = async (
    affectedSets: any[],
  ): Promise<any | null> => {
    const context = grandFinalResetContext;

    if (!context) {
      return null;
    }

    const affectedReset = affectedSets.find(
      (setData) =>
        isValidGrandFinalReset(
          setData,
          context,
        ),
    );

    if (affectedReset) {
      return affectedReset;
    }

    const phaseSets =
      await fetchPhaseGroupSets(
        context.phaseGroupId,
      );

    return (
      phaseSets.find(
        (setData) =>
          isValidGrandFinalReset(
            setData,
            context,
          ),
      ) ?? null
    );
  };

  const updateStreamQueue = async (
    sets: any[],
  ): Promise<void> => {
    await assertBrowserQueueAccess();

    const streamName =
      streamChannel.trim();

    if (!streamName) {
      throw new Error(
        "No stream channel is configured.",
      );
    }

    const streamQueue: QueuedMatch[] =
      sets.map((setData) => {
        const context =
          grandFinalResetContext;

        const usePreservedPlayers =
          isForcedReset(setData) &&
          context !== null;

        const leftPlayer =
          usePreservedPlayers
            ? getQueuedPlayerFromPlayer(
                context!.players[0],
              )
            : getQueuedPlayer(
                setData?.slots?.[0],
              );

        const rightPlayer =
          usePreservedPlayers
            ? getQueuedPlayerFromPlayer(
                context!.players[1],
              )
            : getQueuedPlayer(
                setData?.slots?.[1],
              );

        return {
          id: getSetId(setData),

          game:
            setData?.event?.videogame?.name ??
            "Unknown Game",

          players: [
            leftPlayer,
            rightPlayer,
          ],
        };
      });

    const reference = ref(
      db,
      `/streamQueue/${streamName}`,
    );

    const existing = await get(reference);

    if (
      JSON.stringify(existing.val() ?? []) ===
      JSON.stringify(streamQueue)
    ) {
      return;
    }

    await assertBrowserQueueAccess();

    await set(
      reference,
      streamQueue,
    );
  };

  const publishStreamQueue = async (
    sets: any[],
  ): Promise<void> => {
    await updateStreamQueue(sets);

    lastVisibleStreamSets = sets;

    queueOrderOverride =
      sets.map(getSetId).filter(Boolean);

    const nextSet = sets[0];

    nextMatchHasTBD = Boolean(
      nextSet &&
      !isForcedReset(nextSet) &&
      !isSetFullyPopulated(nextSet),
    );
  };

  // Explicit match loading.
  // This is intentionally separate from form edits.

  const loadSetOntoScoreboard = async (
    setData: any,

    playerOverride:
      [Player, Player] | null = null,
  ): Promise<boolean> => {
    const setId = getSetId(setData);

    if (
      !setId ||
      isCompletedSet(setData)
    ) {
      return false;
    }

    if (
      !playerOverride &&
      !isSetFullyPopulated(setData)
    ) {
      return false;
    }

    await sync.flush();

    const current =
      await assertBrowserQueueAccess();

    const context =
      captureScoreboardContext(
        scoreboardId,
        current,
      );

    const gameTitle =
      resolveScoreboardGame(setData);

    if (currentSetId === setId) {
      currentStartGGSet = setData;

      lastLoadedGameId =
        getGameId(setData) ||
        lastLoadedGameId;

      if (
        current.gameInfo.title !== gameTitle
      ) {
        await sync.run(() =>
          updateGameField(
            context,
            "title",
            gameTitle,
            queueOperationId,
          ),
        );
      }

      return true;
    }

    const updatedPlayers:
      [Player, Player] =
      playerOverride
        ? [
            {
              ...playerOverride[0],
              id: 1,
              score: 0,
              isLosersBracket: true,
            },
            {
              ...playerOverride[1],
              id: 2,
              score: 0,
              isLosersBracket: true,
            },
          ]
        : [
            makePlayer(setData, 0),
            makePlayer(setData, 1),
          ];

    const updatedGameInfo: GameInfo = {
      title: gameTitle,
      round: getDisplayRound(setData),
    };

    await sync.run(() =>
      loadBrowserMatch(
        context,
        updatedPlayers,
        updatedGameInfo,
        queueOperationId,
      ),
    );

    currentSetId = setId;
    currentStartGGSet = setData;

    lastLoadedGameId =
      getGameId(setData);

    return true;
  };

  const advanceScoreboard =
    async (): Promise<void> => {
      if (!awaitingMatchLoad) {
        return;
      }

      if (
        grandFinalResetContext &&
        !forcedGrandFinalResetSet
      ) {
        return;
      }

      const nextSet =
        lastVisibleStreamSets[0];

      if (!nextSet) {
        nextMatchHasTBD = false;
        return;
      }

      const usePreservedPlayers =
        isForcedReset(nextSet);

      if (
        !usePreservedPlayers &&
        !isSetFullyPopulated(nextSet)
      ) {
        nextMatchHasTBD = true;
        return;
      }

      const scoreboardUpdated =
        await loadSetOntoScoreboard(
          nextSet,

          usePreservedPlayers
            ? (
                grandFinalResetContext?.players ??
                null
              )
            : null,
        );

      if (scoreboardUpdated) {
        awaitingMatchLoad = false;
        nextMatchHasTBD = false;
      }
    };

  const retrieveStreamQueue =
    async (): Promise<void> => {
      if (!tournamentId) {
        return;
      }

      if (!streamChannel.trim()) {
        throw new Error(
          "No stream channel is configured.",
        );
      }

      await assertBrowserQueueAccess();

      await restoreQueueOrder();

      const data = await startGGRequest(
        streamQueueQuery,
        {
          tournamentId,
        },
      );

      if (!Array.isArray(data.streamQueue)) {
        throw new Error(
          "Start.gg returned an invalid stream queue.",
        );
      }

      const targetStreamName =
        streamChannel.trim().toLowerCase();

      const stream = data.streamQueue.find(
        (queueEntry: any) =>
          queueEntry?.stream?.streamName
            ?.trim()
            .toLowerCase() === targetStreamName,
      );

      const startGGSetList =
        Array.isArray(stream?.sets)
          ? stream.sets
          : [];

      let visibleSets =
        applyQueueOrderOverride(
          startGGSetList,
        );

      if (
        grandFinalResetContext &&
        !forcedGrandFinalResetSet
      ) {
        try {
          forcedGrandFinalResetSet =
            await findGrandFinalResetSet(
              visibleSets,
            );
        } catch (error) {
          showError(error);
        }
      }

      visibleSets =
        prioritizeGrandFinalReset(
          visibleSets,
        );

      await publishStreamQueue(visibleSets);

      await advanceScoreboard();
    };

  const retrieveTournament =
    async (): Promise<void> => {
      const slug = generateSlug();

      if (!slug) {
        throw new Error(
          "A tournament URL is required.",
        );
      }

      const data = await startGGRequest(
        tournamentQuery,
        { slug },
      );

      const id =
        data?.tournament?.id?.toString();

      if (!id) {
        throw new Error(
          "Unable to retrieve tournament from Start.gg.",
        );
      }

      if (
        grandFinalResetContext &&
        grandFinalResetContext.tournamentId !== id
      ) {
        throw new Error(
          "Finish the pending Grand Finals reset " +
          "before selecting another tournament.",
        );
      }

      if (
        tournamentId &&
        tournamentId !== id
      ) {
        resetBrowserQueueState();
      }

      tournamentId = id;
      activeTournamentSlug = slug;

      if (grandFinalResetContext) {
        submittedSetIds.add(
          grandFinalResetContext.submittedSetId,
        );
      }

      awaitingMatchLoad = true;

      await retrieveStreamQueue();
    };

  const requestStreamQueue =
    async (): Promise<void> => {
      await runQueueOperation(async () => {
        const current =
          await assertBrowserQueueAccess();

        if (
          !currentSetId &&
          !awaitingMatchLoad &&
          !current.grandFinalResetContext &&
          current.players.some(
            (player) => player.score !== 0,
          )
        ) {
          throw new Error(
            "An existing score is present without a known " +
            "active browser set. Review the result before " +
            "clearing scores or loading another match.",
          );
        }

        const requestedUrl =
          tournamentUrl.trim();

        if (!requestedUrl) {
          throw new Error(
            "A tournament URL is required.",
          );
        }

        const changingTournament =
          requestedUrl !==
          (current.startGGUri ?? "").trim();

        if (changingTournament) {
          if (
            current.players.some(
              (player) => player.score !== 0,
            )
          ) {
            throw new Error(
              "Clear the current scores before " +
              "changing tournaments.",
            );
          }

          const context =
            captureScoreboardContext(
              scoreboardId,
              current,
            );

          // Persist the URL only because the
          // operator requested queue retrieval.
          await sync.run(() =>
            updateTournamentUrl(
              context,
              requestedUrl,
              queueOperationId,
            ),
          );

          tournamentUrlDirty = false;

          tournamentUrl = requestedUrl;

          resetBrowserQueueState();
        }

        if (
          !tournamentId ||
          generateSlug() !== activeTournamentSlug
        ) {
          await retrieveTournament();
          return;
        }

        awaitingMatchLoad = true;

        await retrieveStreamQueue();
      });
    };

  const rotateStreamQueue =
    async (): Promise<void> => {
      await runQueueOperation(async () => {
        const current =
          await assertBrowserQueueAccess();

        if (grandFinalResetContext) {
          throw new Error(
            "The stream queue cannot be rotated " +
            "during a Grand Finals reset.",
          );
        }

        if (
          currentSetId &&
          current.players.some(
            (player) => player.score !== 0,
          )
        ) {
          throw new Error(
            "Clear the current scores before " +
            "rotating the stream queue.",
          );
        }

        if (
          lastVisibleStreamSets.length < 2
        ) {
          throw new Error(
            "There is no other match available " +
            "to rotate to.",
          );
        }

        const currentSet =
          lastVisibleStreamSets[0];

        const followingSet =
          lastVisibleStreamSets[1];

        const shouldMoveFollowingSet =
          followingSet &&
          dependsOnSet(
            followingSet,
            getSetId(currentSet),
          );

        const moveCount =
          shouldMoveFollowingSet ? 2 : 1;

        if (
          lastVisibleStreamSets.length <=
          moveCount
        ) {
          throw new Error(
            "There is no independent match " +
            "available to rotate to.",
          );
        }

        const movedSets =
          lastVisibleStreamSets.slice(
            0,
            moveCount,
          );

        const remainingSets =
          lastVisibleStreamSets.slice(
            moveCount,
          );

        const reorderedSets = [
          ...remainingSets,
          ...movedSets,
        ];

        await publishStreamQueue(
          reorderedSets,
        );

        currentSetId = "";
        currentStartGGSet = null;
        awaitingMatchLoad = true;

        await advanceScoreboard();
      });
    };

  // Browser result submission.

  const submitResults = async (
    event: Event,
  ): Promise<void> => {
    event.preventDefault();

    const intendedSetId = currentSetId;

    const intendedContext =
      remoteScoreboard && scoreboardId
        ? captureScoreboardContext(
            scoreboardId,
            remoteScoreboard,
          )
        : null;

    await runQueueOperation(async () => {
      const current =
        await assertBrowserQueueAccess();

      if (
        !intendedContext ||
        !sameScoreboardContext(
          intendedContext,
          captureScoreboardContext(
            scoreboardId,
            current,
          ),
        )
      ) {
        throw new Error(
          "The active match changed before " +
          "submission.",
        );
      }

      if (
        !currentSetId ||
        !currentStartGGSet ||
        currentSetId !== intendedSetId
      ) {
        throw new Error(
          "No matching Start.gg set is loaded.",
        );
      }

      if (awaitingMatchLoad) {
        throw new Error(
          "The scoreboard is waiting for " +
          "the next match.",
        );
      }

      const currentPlayers =
        current.players;

      const leftScore = normalizeScore(
        currentPlayers[0].score,
      );

      const rightScore = normalizeScore(
        currentPlayers[1].score,
      );

      if (leftScore === rightScore) {
        throw new Error(
          "Match results cannot be submitted " +
          "with a tied score.",
        );
      }

      const submittedSetId =
        currentSetId;

      if (
        submittedSetIds.has(submittedSetId)
      ) {
        throw new Error(
          "This match has already been submitted.",
        );
      }

      const winnerIndex =
        leftScore > rightScore ? 0 : 1;

      const loserIndex =
        winnerIndex === 0 ? 1 : 0;

      const winnerPlayer =
        currentPlayers[winnerIndex];

      const loserPlayer =
        currentPlayers[loserIndex];

      const winnerId =
        winnerPlayer.startId;

      const loserId =
        loserPlayer.startId;

      if (!winnerId || !loserId) {
        throw new Error(
          "The current match is missing " +
          "Start.gg entrant IDs.",
        );
      }

      const loadedEntrantIds =
        currentPlayers
          .map((player) => player.startId)
          .sort();

      const expectedEntrantIds = (
        isForcedReset(currentStartGGSet) &&
        grandFinalResetContext
          ? grandFinalResetContext.players.map(
              (player) => player.startId,
            )
          : (
              currentStartGGSet.slots ?? []
            ).map(
              (slot: any) =>
                slot?.entrant?.id?.toString() ??
                "",
            )
      ).sort();

      if (
        expectedEntrantIds.length !== 2 ||
        !loadedEntrantIds.every(
          (id, index) =>
            id === expectedEntrantIds[index],
        )
      ) {
        throw new Error(
          "The scoreboard players no longer " +
          "match the Start.gg set.",
        );
      }

      const winnerScore = normalizeScore(
        winnerPlayer.score,
      );

      const loserScore = normalizeScore(
        loserPlayer.score,
      );

      const needsGrandFinalReset =
        isGrandFinal(currentStartGGSet) &&
        winnerPlayer.isLosersBracket;

      const submittingGrandFinalReset =
        isGrandFinalReset(currentStartGGSet);

      const phaseGroupId =
        getPhaseGroupId(currentStartGGSet);

      if (
        needsGrandFinalReset &&
        !phaseGroupId
      ) {
        throw new Error(
          "Unable to identify the Grand Finals " +
          "phase group.",
        );
      }

      const resetContext:
        GrandFinalResetContext | null =
        needsGrandFinalReset
          ? {
              tournamentId,
              phaseGroupId,
              submittedSetId,

              players:
                clonePlayersForGrandFinalReset(
                  currentPlayers,
                ),
            }
          : null;

      const gameData: {
        winnerId: string;
        gameNum: number;
      }[] = [];

      let gameNum = 1;

      for (let i = 0; i < loserScore; i++) {
        gameData.push({
          winnerId: loserId,
          gameNum: gameNum++,
        });
      }

      for (let i = 0; i < winnerScore; i++) {
        gameData.push({
          winnerId,
          gameNum: gameNum++,
        });
      }

      const query = `
        mutation ReportSetMutation(
          $setId: ID!,
          $winnerId: ID,
          $gameData: [BracketSetGameDataInput]
        ) {
          reportBracketSet(
            setId: $setId,
            winnerId: $winnerId,
            gameData: $gameData
          ) {
            id
            fullRoundText
            round
            state
            winnerId
            games {
              winnerId
            }
            phaseGroup {
              id
            }
            slots {
              id
              slotIndex
              prereqId
              prereqType
              prereqPlacement
              entrant {
                id
                team {
                  id
                  name
                }
                name
                initialSeedNum
                participants {
                  prefix
                  user {
                    authorizations {
                      externalUsername
                      type
                    }
                    genderPronoun
                  }
                }
              }
            }
            event {
              id
              videogame {
                name
                displayName
                id
              }
            }
          }
        }
      `;

      // Ensure the score did not change while
      // preparing the submission.
      const latest =
        await assertBrowserQueueAccess();

      if (
        !sameScoreboardContext(
          intendedContext,
          captureScoreboardContext(
            scoreboardId,
            latest,
          ),
        ) ||
        latest.players[0].score !== leftScore ||
        latest.players[1].score !== rightScore ||
        latest.players[winnerIndex]
          .isLosersBracket !==
            winnerPlayer.isLosersBracket
      ) {
        throw new Error(
          "The score or match changed before " +
          "submission. Review the current result.",
        );
      }

      // Never automatically retry a result
      // after an ambiguous Start.gg response.
      reportInDoubt = true;

      await sync.run(() =>
        markBrowserSubmission(
          scoreboardId,
          queueOperationId,
          {
            setId: submittedSetId,
            winnerId,
            loserId,
            winnerScore,
            loserScore,
            grandFinalReset: submittingGrandFinalReset,
            resetContext,
            createdAt: new Date().toISOString(),
          },
        ),
      );

      await assertBrowserQueueAccess();

      const data = await startGGRequest(
        query,
        {
          setId: submittedSetId,
          winnerId,
          gameData,
        },
      );

      const affectedSets =
        Array.isArray(data.reportBracketSet)
          ? data.reportBracketSet
          : [];

      const reportedSet =
        affectedSets.find(
          (setData: any) =>
            getSetId(setData) === submittedSetId &&
            Number(setData?.state) === 3,
        );

      const reportedGames = reportedSet?.games;

      const exactResult =
        reportedSet?.winnerId?.toString() === winnerId &&
        Array.isArray(reportedGames) &&
        reportedGames.length === winnerScore + loserScore &&
        reportedGames.filter(
          (game: any) =>
            game?.winnerId?.toString() === winnerId,
        ).length === winnerScore &&
        reportedGames.filter(
          (game: any) =>
            game?.winnerId?.toString() === loserId,
        ).length === loserScore;

      if (!exactResult) {
        throw new Error(
          "Start.gg did not confirm the exact submitted result.",
        );
      }

      await sync.run(() =>
        confirmBrowserSubmission(
          scoreboardId,
          queueOperationId,
        ),
      );

      submittedSetIds.add(submittedSetId);

      affectedSets.forEach(
        (setData: any) => {
          if (Number(setData?.state) === 3) {
            const id = getSetId(setData);

            if (id) {
              submittedSetIds.add(id);
            }
          }
        },
      );

      lastLoadedGameId =
        getGameId(currentStartGGSet) ||
        lastLoadedGameId;

      if (submittingGrandFinalReset) {
        forcedGrandFinalResetSet = null;
        grandFinalResetContext = null;
      }

      if (resetContext) {
        grandFinalResetContext = resetContext;
      }

      currentSetId = "";
      currentStartGGSet = null;

      awaitingMatchLoad = true;
      nextMatchHasTBD = false;

      queueOrderOverride =
        queueOrderOverride.filter(
          (setId) =>
            !submittedSetIds.has(setId),
        );

      let remainingSets =
        lastVisibleStreamSets.filter(
          (setData) =>
            !isCompletedSet(setData),
        );

      const affectedSetsById =
        new Map<string, any>(
          affectedSets.map(
            (setData: any) => [
              getSetId(setData),
              setData,
            ],
          ),
        );

      remainingSets =
        remainingSets.map(
          (setData) =>
            affectedSetsById.get(
              getSetId(setData),
            ) ?? setData,
        );

      // Start.gg confirmed the report and
      // required reset state has been saved.
      reportInDoubt = false;

      if (resetContext) {
        try {
          forcedGrandFinalResetSet =
            await findGrandFinalResetSet(
              affectedSets,
            );
        } catch (error) {
          forcedGrandFinalResetSet = null;

          showError(error);
        }

        remainingSets =
          prioritizeGrandFinalReset(
            remainingSets,
          );

        await publishStreamQueue(
          remainingSets,
        );

        if (forcedGrandFinalResetSet) {
          await advanceScoreboard();
          return;
        }

        await retrieveStreamQueue();

        return;
      }

      await publishStreamQueue(
        remainingSets,
      );

      await retrieveStreamQueue();
    });
  };

  // Scoreboard selection and subscriptions.

  const getScoreboard = async (
    event: Event,
  ): Promise<void> => {
    const select =
      event.currentTarget as HTMLSelectElement;

    const selectedId = select.value;

    if (
      !selectedId ||
      selectedId === scoreboardId ||
      queueBusy
    ) {
      return;
    }

    if (reportInDoubt) {
      select.value = scoreboardId;

      showError(
        new Error(
          "Review the unconfirmed result in " +
          "Start.gg before changing scoreboards.",
        ),
      );

      return;
    }

    if (
      tournamentUrlDirty &&
      !window.confirm(
        "Discard the unsaved tournament URL?",
      )
    ) {
      select.value = scoreboardId;

      return;
    }

    queueBusy = true;
    isLoading = true;
    isTransitioning = true;
    errMsg = null;

    try {
      // Only flush actual pending edits.
      await sync.flush();

      if (destroyed) {
        return;
      }

      resetBrowserQueueState();

      scoreboardId = selectedId;
      remoteScoreboard = null;

      tournamentUrl = "";
      tournamentUrlDirty = false;

      await sync.select(selectedId);
    } catch (error) {
      select.value = scoreboardId;
      showError(error);
    } finally {
      queueBusy = false;
      isLoading = false;
      isTransitioning = false;
    }
  };

  onMount(() => {
    isLoading = true;

    const unsubscribeList =
      subscribeScoreboards(
        (updatedScoreboards) => {
          if (destroyed) {
            return;
          }

          scoreboards = updatedScoreboards;
          isLoading = false;
        },

        (error) => {
          isLoading = false;
          showError(error);
        },
      );

    const streamQueueInterval =
      window.setInterval(() => {
        if (
          destroyed ||
          !tournamentId ||
          queueBusy ||
          browserQueueLocked ||
          reportInDoubt ||
          tournamentUrlDirty
        ) {
          return;
        }

        void runQueueOperation(
          retrieveStreamQueue,
        );
      }, 30000);

    return () => {
      destroyed = true;

      window.clearInterval(
        streamQueueInterval,
      );

      unsubscribeList();

      sync.dispose();
    };
  });
</script>

<div class="update">
  <div class="add-button">
    <Link to="/manager">
      Add/Edit Scoreboards
    </Link>
  </div>

  {#if scoreboards.length >= 1}
    <div class="menu-wrapper">
      <div class="menu">
        <p>Select a scoreboard:</p>

        <select
          name="scoreboards"
          value={scoreboardId}
          on:change={getScoreboard}
          disabled={queueBusy}
          aria-label="Select a scoreboard"
        >
          <option value="" disabled>
            Select a scoreboard
          </option>

          {#each scoreboards as scoreboard}
            <option value={scoreboard.id}>
              {scoreboard.scoreboardName}
            </option>
          {/each}
        </select>

        {#if scoreboardId}
          <p>Tournament Management:</p>

          <select
            value={ownershipMode ?? ""}
            on:change={changeOwnership}
            disabled={queueBusy ||
              pendingSubmission ||
              reportInDoubt ||
              !!grandFinalResetContext ||
              !!remoteScoreboard?.tournamentOperation}
            aria-label="Tournament management"
          >
            <option value="" disabled>
              Unknown
            </option>
            <option value="ruby">
              Stream Deck
            </option>
            <option value="browser">
              Browser
            </option>
            <option value="manual">
              Manual
            </option>
          </select>

          <p>Tournament URL:</p>

          <input
            type="text"
            value={tournamentUrl}
            on:input={editTournamentUrl}
            placeholder="Tournament URL"
            disabled={queueBusy ||
              browserQueueLocked}
            aria-label="Tournament URL"
          />

          <p>Game:</p>

          <select
            value={gameInfo.title}
            on:change={(event) =>
              editGame("title", event)}
            disabled={isTransitioning ||
              gameControlsLocked}
            aria-label="Game"
          >
            {#each games as game}
              <option value={game.data}>
                {game.name}
              </option>
            {/each}
          </select>

          <p>Round:</p>

          <input
            type="text"
            value={gameInfo.round}
            on:input={(event) =>
              editGame("round", event)}
            disabled={isTransitioning ||
              gameControlsLocked}
            class="round"
            aria-label="Tournament round"
          />
        {/if}
      </div>

      {#if scoreboardId}
        <div class="menu-controls">
          <button
            type="button"
            on:click={() =>
              void requestStreamQueue()}
            disabled={queueBusy ||
              browserQueueLocked ||
              reportInDoubt}
          >
            Retrieve Stream Queue
          </button>

          <button
            type="button"
            on:click={submitResults}
            disabled={queueBusy ||
              browserQueueLocked ||
              reportInDoubt ||
              !currentSetId ||
              awaitingMatchLoad}
          >
            Submit Match Results
          </button>

          <button
            type="button"
            on:click={() =>
              void rotateStreamQueue()}
            disabled={queueBusy ||
              browserQueueLocked ||
              reportInDoubt ||
              !tournamentId ||
              grandFinalResetContext !== null}
          >
            Rotate Stream Queue
          </button>

          <button
            type="button"
            on:click={openStreamQueue}
            disabled={!streamChannel}
          >
            Launch Stream Queue
          </button>
        </div>
      {/if}
    </div>

    {#if remoteScoreboard?.tournamentOperation &&
      remoteScoreboard.tournamentOperation.id !== queueOperationId}
      <div class="management-notice" role="status">
        Tournament operation locked by
        {remoteScoreboard.tournamentOperation.owner}.

        {#if remoteScoreboard.tournamentOperation.submission}
          A recorded result submission requires review.
        {/if}

        <p>
          Operation ID:
          {remoteScoreboard.tournamentOperation.id}
        </p>
      </div>
    {/if}

    {#if scoreboardId && pendingSubmission}
      <div class="tbd-notice" role="status">
        A tournament result is awaiting confirmation.
        Scoring and queue operations are temporarily
        locked.
      </div>
    {:else if scoreboardId && reportInDoubt}
      <div class="error-notice" role="alert">
        The last result submission could not be fully
        confirmed. Review the result and any Grand
        Finals reset in Start.gg before reloading this
        page. Do not blindly resubmit the result.
      </div>
    {:else if scoreboardId && browserQueueLocked && remoteScoreboard}
      <div class="management-notice" role="status">
        Live Firebase synchronization is active.
        Tournament management is currently unavailable
        in the browser.
      </div>
    {/if}

    {#if scoreboardId && grandFinalResetContext && awaitingMatchLoad}
      <div class="tbd-notice" role="status">
        Grand Finals has been reset. The scoreboard is
        waiting for Start.gg to populate the reset
        match. The reset will automatically take
        priority over all other queued matches.
      </div>
    {:else if scoreboardId && nextMatchHasTBD}
      <div class="tbd-notice" role="status">
        The next match is still waiting on one or more
        players to be determined. The scoreboard is
        holding the current match and will advance
        automatically once both players are available.
      </div>
    {:else if scoreboardId && awaitingMatchLoad}
      <div class="tbd-notice" role="status">
        Waiting for the next stream match. The stream
        queue will continue updating automatically.
      </div>
    {/if}

    {#if scoreboardId && grandFinalResetContext && !awaitingMatchLoad && currentSetId}
      <div class="reset-notice" role="status">
        Grand Finals Reset is active. Queue rotation
        is disabled until the reset results have been
        submitted.
      </div>
    {/if}
  {:else if !isLoading}
    <p class="error">
      No scoreboards found. Please create a
      scoreboard first.
    </p>
  {/if}

  {#if errMsg}
    <div class="error-notice" role="alert">
      {errMsg}
    </div>
  {/if}

  {#if isLoading}
    <p>Loading...</p>
  {/if}

  {#if players.length >= 2 && commentators.length >= 2}
    <div class="wrapper">
      <form on:submit={flushEdits}>
        <fieldset
          disabled={isTransitioning ||
            playerControlsLocked ||
            reportInDoubt}
        >
          <h3>Players:</h3>

          <div class="players-wrapper">
            {#each sides as side}
              {#if side === 1}
                <div class="control-buttons">
                  <button
                    type="button"
                    on:click={clearScores}
                  >
                    Clear Scores
                  </button>

                  <button
                    type="button"
                    on:click={swapSides}
                  >
                    Swap Sides
                  </button>

                  <button
                    type="button"
                    on:click={() =>
                      copyScene("scoreboard")}
                  >
                    Copy Scene
                  </button>
                </div>
              {/if}

              <div
                class={side === 0
                  ? "player-one"
                  : "player-two"}
              >
                <div
                  class={side === 0
                    ? "player-one-wrapper"
                    : "player-two-wrapper"}
                >
                  <div class="player-info wrapper">
                    <div class="team">
                      <p>Team:</p>

                      <input
                        type="text"
                        value={players[side].teamName}
                        on:input={(event) =>
                          editPlayer(
                            side,
                            "teamName",
                            event,
                          )}
                        aria-label={`Player ${side + 1} team`}
                      />
                    </div>

                    <div class="player-name">
                      <p>Player Name:</p>

                      <input
                        type="text"
                        value={players[side].playerName}
                        on:input={(event) =>
                          editPlayer(
                            side,
                            "playerName",
                            event,
                          )}
                        aria-label={`Player ${side + 1} name`}
                      />
                    </div>

                    {#if isTeams && players[side].teammates?.length}
                      <div class="teammates">
                        <p>Teammates:</p>

                        {#each players[side].teammates ?? [] as teammate, index}
                          <input
                            type="text"
                            value={teammate.name}
                            on:input={(event) =>
                              editTeammate(
                                side,
                                index,
                                event,
                              )}
                            aria-label={`Player ${side + 1} teammate ${index + 1}`}
                          />
                        {/each}
                      </div>
                    {/if}

                    {#if !isTeams}
                      <div class="player-seed">
                        <p>Seed:</p>

                        <input
                          type="number"
                          value={players[side].seed}
                          on:input={(event) =>
                            editPlayer(
                              side,
                              "seed",
                              event,
                            )}
                          aria-label={`Player ${side + 1} seed`}
                        />
                      </div>

                      <div class="player-pronouns">
                        <p>Pronouns:</p>

                        <input
                          type="text"
                          value={players[side].pronouns}
                          on:input={(event) =>
                            editPlayer(
                              side,
                              "pronouns",
                              event,
                            )}
                          aria-label={`Player ${side + 1} pronouns`}
                        />
                      </div>

                      <div class="player-x-handle">
                        <p>
                          Twitter/Bsky (Exclude @):
                        </p>

                        <input
                          type="text"
                          value={players[side].xHandle}
                          on:input={(event) =>
                            editPlayer(
                              side,
                              "xHandle",
                              event,
                            )}
                          aria-label={`Player ${side + 1} social handle`}
                        />
                      </div>
                    {/if}

                    <div class="losers-bracket">
                      <p>Losers Bracket:</p>

                      <input
                        type="checkbox"
                        checked={players[side]
                          .isLosersBracket}
                        on:change={(event) =>
                          setLosers(
                            side,
                            event,
                          )}
                        aria-label={`Player ${side + 1} losers bracket`}
                      />
                    </div>
                  </div>

                  <div class="score">
                    <p>Score:</p>

                    <div class="score-wrapper">
                      <div>
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={players[side].score}
                          on:change={(event) =>
                            setScore(
                              side,
                              event,
                            )}
                          aria-label={`Player ${side + 1} score`}
                        />

                        {#if isTeams}
                          <button
                            type="button"
                            on:click={() =>
                              rotateTeammates(side)}
                          >
                            Rotate
                          </button>

                          <button
                            type="button"
                            on:click={() =>
                              eliminatePlayer(side)}
                          >
                            Eliminate
                          </button>
                        {/if}
                      </div>

                      <div class="number-buttons">
                        <button
                          type="button"
                          class="plus"
                          on:click={() =>
                            updateScore(
                              side,
                              "+",
                            )}
                          aria-label={`Increment player ${side + 1} score`}
                        >
                          +
                        </button>

                        <button
                          type="button"
                          class="minus"
                          on:click={() =>
                            updateScore(
                              side,
                              "-",
                            )}
                          aria-label={`Decrement player ${side + 1} score`}
                        >
                          -
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            {/each}
          </div>
        </fieldset>

        <fieldset disabled={isTransitioning}>
          <h3>Commentators:</h3>

          <div class="commentator-info">
            {#each sides as side}
              {#if side === 1}
                <div class="control-buttons">
                  <button
                    type="button"
                    on:click={swapCommentatorSides}
                  >
                    Swap Sides
                  </button>

                  <button
                    type="button"
                    on:click={() =>
                      copyScene("commentators")}
                  >
                    Copy Scene
                  </button>
                </div>
              {/if}

              <div
                class={side === 0
                  ? "commentator-one"
                  : "commentator-two"}
              >
                <p>
                  {side === 0
                    ? "Left"
                    : "Right"}
                  Commentator:
                </p>

                <div
                  class={side === 0
                    ? "commentator-one-wrapper"
                    : "commentator-two-wrapper"}
                >
                  <div class="team">
                    <p>Team:</p>

                    <input
                      type="text"
                      value={commentators[side].teamName}
                      on:input={(event) =>
                        editCommentator(
                          side,
                          "teamName",
                          event,
                        )}
                      aria-label={`Commentator ${side + 1} team`}
                    />
                  </div>

                  <div class="commentator-name">
                    <p>Commentator Name:</p>

                    <input
                      type="text"
                      value={commentators[side]
                        .commentatorName}
                      on:input={(event) =>
                        editCommentator(
                          side,
                          "commentatorName",
                          event,
                        )}
                      aria-label={`Commentator ${side + 1} name`}
                    />
                  </div>

                  <div class="x-handle">
                    <p>
                      Twitter/Bsky (Exclude @):
                    </p>

                    <input
                      type="text"
                      value={commentators[side].xHandle}
                      on:input={(event) =>
                        editCommentator(
                          side,
                          "xHandle",
                          event,
                        )}
                      aria-label={`Commentator ${side + 1} social handle`}
                    />
                  </div>
                </div>
              </div>
            {/each}
          </div>
        </fieldset>
      </form>
    </div>
  {/if}
</div>

<style>
  .round {
    margin-bottom: 0 !important;
  }

  .update {
    text-align: left;
    max-width: 720px;
    margin: 0 auto;
  }

  fieldset {
    border: 0;
    padding: 0;
    margin: 0;
    min-width: 0;
  }

  .tbd-notice,
  .reset-notice,
  .error-notice,
  .management-notice {
    margin: 15px 0 20px;
    padding: 12px 15px;
    border-radius: 5px;
    font-weight: bold;
  }

  .tbd-notice {
    background: #ffed97;
    color: #280137;
  }

  .reset-notice {
    background: #c065ff;
    color: #280137;
  }

  .error-notice {
    background: #eb0405;
    color: white;
  }

  .management-notice {
    background: #302d59;
    color: white;
  }

  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .player-one,
  .commentator-one {
    padding: 10px;
    border-radius: 5px;
    border: 2px solid #ffed97;
  }

  .player-two,
  .commentator-two {
    padding: 10px;
    border-radius: 5px;
    border: 2px solid #235ba8;
  }

  .players-wrapper {
    margin-bottom: 20px;
    display: grid;
    grid-gap: 5px;
    grid-template-columns: 1fr 1fr 1fr;
  }

  p {
    margin: 0;
  }

  .commentator-info {
    display: grid;
    grid-gap: 5px;
    grid-template-columns: 1.7fr 1fr 1.7fr;
  }

  .player-one-wrapper,
  .player-two-wrapper {
    display: grid;
    grid-gap: 5px;
    grid-template-columns: 4fr 1fr;
  }

  .player-one-wrapper .player-info,
  .player-two-wrapper .player-info {
    width: 105px;
    margin-right: 15px;
  }

  .player-one-wrapper .player-info input,
  .player-two-wrapper .player-info input {
    width: 100%;
  }

  input[type="number"] {
    margin-right: 5px;
  }

  .losers-bracket {
    text-align: center;
  }

  .score-wrapper {
    display: grid;
    grid-template-columns: 1fr 1fr;
    margin-top: 20px;
  }

  .score-wrapper input {
    font-size: 2.1rem;
    max-width: 2.7rem;
    padding: 20px 15px;
    -webkit-appearance: none;
    -moz-appearance: textfield;
    appearance: none;
    border: 1px solid red;
    text-align: center;
    border-radius: 5px;
  }

  .score-wrapper input::-moz-outer-spin-button,
  .score-wrapper input::-moz-inner-spin-button {
    display: none;
  }

  .score-wrapper input::-webkit-outer-spin-button,
  .score-wrapper input::-webkit-inner-spin-button {
    display: none;
  }

  .score-wrapper .number-buttons button {
    height: 40px;
    width: 40px;
    font-size: 1.3rem;
    font-weight: bold;
    padding: 0;
    text-align: center;
    color: black;
    margin-bottom: 0;
    margin-top: 0;
  }

  .score-wrapper button {
    width: 100%;
    font-size: 0.9rem;
    background: #c065ff;
    color: #280137;
    margin-bottom: 5px;
    margin-top: 5px;
  }

  .score-wrapper button.minus {
    background: yellow;
  }

  .score-wrapper button.plus {
    background: green;
  }

  .control-buttons {
    margin: 20px 10px;
  }

  .control-buttons button {
    margin-top: 15px;
    background: #c065ff;
    color: #280137;
    width: 100%;
  }

  select {
    margin-bottom: 20px;
  }

  .add-button {
    display: inline-block;
    padding: 15px 10px;
    position: fixed;
    top: 10px;
    left: 10px;
    text-decoration: none;
    background-color: red;
    border-radius: 5px;
    font-weight: bold;
  }

  :global(.add-button a) {
    color: white;
  }

  .menu-wrapper {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    grid-gap: 10px;
  }

  .menu-wrapper select {
    margin-bottom: 5px;
  }

  .menu-wrapper button {
    margin-top: 35px;
    background: #c065ff;
    color: #280137;
    width: 100%;
  }
</style>