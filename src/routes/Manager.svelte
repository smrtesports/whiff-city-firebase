<script lang="ts">
  import { onMount } from "svelte";
  import { Link } from "svelte-routing";
  import type { Unsubscribe } from "firebase/database";

  import {
    createScoreboard,
    subscribeScoreboard,
    subscribeScoreboards,
    updateScoreboardConfiguration,
  } from "../utils/scoreboardService";

  import type {
    Scoreboard,
    ScoreboardConfiguration,
    ScoreboardsSimple,
    Player,
    Commentator,
    Teammate,
  } from "../utils/types";

  type ConfigurationField = keyof ScoreboardConfiguration;

  let scoreboardId = "";
  let scoreboards: ScoreboardsSimple[] = [];

  let scoreboardName = "";
  let streamUrl = "";
  let isTeams = false;
  let numberOfTeammates = 2;

  let latestScoreboard: Scoreboard | null = null;

  let dirtyFields = new Set<ConfigurationField>();

  let success = false;
  let error: string | null = null;

  let isLoading = false;
  let isSaving = false;
  let isListLoading = true;

  let destroyed = false;
  let subscriptionGeneration = 0;

  let unsubscribeScoreboard: Unsubscribe | null = null;
  let unsubscribeScoreboards: Unsubscribe | null = null;

  const getErrorMessage = (value: unknown): string => {
    return value instanceof Error
      ? value.message
      : String(value);
  };

  const clearFeedback = (): void => {
    success = false;
    error = null;
  };

  const resetDirtyFields = (): void => {
    dirtyFields = new Set<ConfigurationField>();
  };

  const markDirty = (
    field: ConfigurationField,
  ): void => {
    dirtyFields = new Set([
      ...dirtyFields,
      field,
    ]);

    clearFeedback();
  };

  const generateSeedTeammates = (): Teammate[] => {
    if (!isTeams) {
      return [];
    }

    return Array.from(
      {
        length: Math.max(
          0,
          numberOfTeammates - 1,
        ),
      },
      () => ({
        name: "",
        isEliminated: false,
      }),
    );
  };

  const generateSeedPlayer = (
    id: number,
  ): Player => {
    return {
      id,
      teamName: "",
      playerName: "",
      score: 0,
      isLosersBracket: false,
      startId: "",
      teammates: generateSeedTeammates(),
      pronouns: "",
      xHandle: "",
      seed: 0,
    };
  };

  const generateSeedCommentator = (
    id: number,
  ): Commentator => {
    return {
      id,
      teamName: "",
      commentatorName: "",
      xHandle: "",
    };
  };

  const retrieveTeamSize = (
    scoreboard: Scoreboard,
  ): number => {
    if (!scoreboard.isTeams) {
      return 2;
    }

    return Math.max(
      1,
      ...scoreboard.players.map(
        (player) =>
          1 + (player.teammates?.length ?? 0),
      ),
    );
  };

  const hydrateConfiguration = (
    scoreboard: Scoreboard,
    force = false,
  ): void => {
    latestScoreboard = scoreboard;

    if (
      force ||
      !dirtyFields.has("scoreboardName")
    ) {
      scoreboardName =
        scoreboard.scoreboardName;
    }

    if (
      force ||
      !dirtyFields.has("streamUrl")
    ) {
      streamUrl =
        scoreboard.streamUrl;
    }

    if (
      force ||
      !dirtyFields.has("isTeams")
    ) {
      isTeams =
        scoreboard.isTeams;
    }

    numberOfTeammates = retrieveTeamSize(
      scoreboard,
    );
  };

  const detachScoreboardSubscription = (): void => {
    subscriptionGeneration += 1;

    if (unsubscribeScoreboard) {
      unsubscribeScoreboard();
      unsubscribeScoreboard = null;
    }
  };

  const resetForm = (): void => {
    scoreboardName = "";
    streamUrl = "";
    isTeams = false;
    numberOfTeammates = 2;

    latestScoreboard = null;

    resetDirtyFields();
    clearFeedback();
  };

  const selectScoreboard = (
    selectedId: string,
  ): void => {
    detachScoreboardSubscription();
    resetForm();

    scoreboardId = selectedId;

    if (!selectedId) {
      isLoading = false;
      return;
    }

    isLoading = true;

    const generation =
      subscriptionGeneration;

    try {
      unsubscribeScoreboard = subscribeScoreboard(
        selectedId,

        (scoreboard) => {
          if (
            destroyed ||
            generation !== subscriptionGeneration
          ) {
            return;
          }

          isLoading = false;

          if (!scoreboard) {
            latestScoreboard = null;
            success = false;

            error =
              "The selected scoreboard no longer exists.";

            return;
          }

          hydrateConfiguration(
            scoreboard,
          );
        },

        (subscriptionError) => {
          if (
            destroyed ||
            generation !== subscriptionGeneration
          ) {
            return;
          }

          isLoading = false;
          success = false;
          latestScoreboard = null;

          error = getErrorMessage(
            subscriptionError,
          );
        },
      );
    } catch (subscriptionError) {
      isLoading = false;
      success = false;

      error = getErrorMessage(
        subscriptionError,
      );
    }
  };

  const handleScoreboardSelection = (
    event: Event,
  ): void => {
    const select =
      event.currentTarget as HTMLSelectElement;

    const selectedId = select.value;

    if (selectedId === scoreboardId) {
      return;
    }

    if (dirtyFields.size > 0) {
      const discardChanges = window.confirm(
        "Discard unsaved scoreboard configuration changes?",
      );

      if (!discardChanges) {
        select.value = scoreboardId;
        return;
      }
    }

    selectScoreboard(selectedId);
  };

  const handleScoreboardNameInput = (
    event: Event,
  ): void => {
    const input =
      event.currentTarget as HTMLInputElement;

    scoreboardName = input.value;

    markDirty("scoreboardName");
  };

  const handleStreamUrlInput = (
    event: Event,
  ): void => {
    const input =
      event.currentTarget as HTMLInputElement;

    streamUrl = input.value;

    markDirty("streamUrl");
  };

  const handleTeamModeChange = (
    event: Event,
  ): void => {
    const input =
      event.currentTarget as HTMLInputElement;

    isTeams = input.checked;

    markDirty("isTeams");

    if (!scoreboardId) {
      numberOfTeammates = 2;
    }
  };

  const handleTeamSizeInput = (
    event: Event,
  ): void => {
    const input =
      event.currentTarget as HTMLInputElement;

    numberOfTeammates = input.valueAsNumber;

    clearFeedback();
  };

  const validateScoreboardName = (
    value: string,
  ): string => {
    const normalized = value.trim();

    if (!normalized) {
      throw new Error(
        "A scoreboard name is required.",
      );
    }

    return normalized;
  };

  const validateStreamName = (
    value: string,
  ): string => {
    const normalized = value.trim();

    if (
      !normalized ||
      /[.#$\[\]/\x00-\x1F\x7F]/.test(normalized)
    ) {
      throw new Error(
        "A valid stream channel name is required.",
      );
    }

    return normalized;
  };

  const validateTeamSize = (): void => {
    if (!isTeams) {
      return;
    }

    if (
      !Number.isInteger(numberOfTeammates) ||
      numberOfTeammates < 2
    ) {
      throw new Error(
        "A teams scoreboard requires at least two players per team.",
      );
    }
  };

  const buildNewScoreboard = (): Scoreboard => {
    validateTeamSize();

    return {
      scoreboardName: validateScoreboardName(
        scoreboardName,
      ),

      streamUrl: validateStreamName(
        streamUrl,
      ),

      isTeams,

      players: [
        generateSeedPlayer(1),
        generateSeedPlayer(2),
      ],

      commentators: [
        generateSeedCommentator(1),
        generateSeedCommentator(2),
      ],

      gameInfo: {
        title: "sf6",
        round: "",
      },

      startGGUri: "",
    };
  };

  const buildConfigurationUpdate =
    (): Partial<ScoreboardConfiguration> => {
      if (!latestScoreboard) {
        throw new Error(
          "The selected scoreboard is unavailable.",
        );
      }

      const configuration:
        Partial<ScoreboardConfiguration> = {};

      if (dirtyFields.has("scoreboardName")) {
        const name = validateScoreboardName(
          scoreboardName,
        );

        if (
          name !== latestScoreboard.scoreboardName
        ) {
          configuration.scoreboardName = name;
        }
      }

      if (dirtyFields.has("streamUrl")) {
        const streamName = validateStreamName(
          streamUrl,
        );

        if (
          streamName !== latestScoreboard.streamUrl
        ) {
          configuration.streamUrl = streamName;
        }
      }

      if (
        dirtyFields.has("isTeams") &&
        isTeams !== latestScoreboard.isTeams
      ) {
        configuration.isTeams = isTeams;
      }

      return configuration;
    };

  const submitScoreboard = async (
    event: SubmitEvent,
  ): Promise<void> => {
    event.preventDefault();

    if (
      isSaving ||
      isLoading ||
      destroyed
    ) {
      return;
    }

    clearFeedback();

    isSaving = true;

    const selectedId = scoreboardId;

    const generation =
      subscriptionGeneration;

    try {
      if (!selectedId) {
        const scoreboard = buildNewScoreboard();

        const newId = await createScoreboard(
          scoreboard,
        );

        if (destroyed) {
          return;
        }

        selectScoreboard(newId);

        success = true;

        return;
      }

      const configuration =
        buildConfigurationUpdate();

      if (
        Object.keys(configuration).length === 0
      ) {
        resetDirtyFields();

        if (latestScoreboard) {
          hydrateConfiguration(
            latestScoreboard,
            true,
          );
        }

        return;
      }

      const updatedScoreboard =
        await updateScoreboardConfiguration(
          selectedId,
          configuration,
        );

      if (
        destroyed ||
        generation !== subscriptionGeneration
      ) {
        return;
      }

      resetDirtyFields();

      // Retain the latest subscription snapshot if
      // one arrived during the save. Otherwise use
      // the confirmed transaction result.
      hydrateConfiguration(
        latestScoreboard ?? updatedScoreboard,
        true,
      );

      success = true;
    } catch (submitError) {
      if (
        destroyed ||
        generation !== subscriptionGeneration
      ) {
        return;
      }

      success = false;

      error = getErrorMessage(
        submitError,
      );
    } finally {
      if (!destroyed) {
        isSaving = false;
      }
    }
  };

  const discardLocalChanges = (): void => {
    if (isSaving) {
      return;
    }

    if (!scoreboardId) {
      resetForm();
      return;
    }

    if (!latestScoreboard) {
      return;
    }

    resetDirtyFields();
    clearFeedback();

    hydrateConfiguration(
      latestScoreboard,
      true,
    );
  };

  onMount(() => {
    unsubscribeScoreboards = subscribeScoreboards(
      (updatedScoreboards) => {
        if (destroyed) {
          return;
        }

        scoreboards = updatedScoreboards;
        isListLoading = false;
      },

      (subscriptionError) => {
        if (destroyed) {
          return;
        }

        isListLoading = false;
        success = false;

        error = getErrorMessage(
          subscriptionError,
        );
      },
    );

    return () => {
      destroyed = true;

      detachScoreboardSubscription();

      if (unsubscribeScoreboards) {
        unsubscribeScoreboards();
        unsubscribeScoreboards = null;
      }
    };
  });
</script>

<div>
  <div class="back-button">
    <Link to="/">Back</Link>
  </div>

  {#if $success}
    <p class="success">
      Scoreboard updated successfully!
    </p>
  {:else if error}
    <p class="error">
      <span>Error:</span> {error}
    </p>
  {/if}

  <h1>Scoreboard manager</h1>

  <select
    aria-label="Select a scoreboard"
    value={scoreboardId}
    on:change={handleScoreboardSelection}
    disabled={isSaving || isListLoading}
  >
    <option value="">
      Add a new scoreboard
    </option>

    {#each scoreboards as scoreboard}
      <option value={scoreboard.id}>
        {scoreboard.scoreboardName}
      </option>
    {/each}
  </select>

  {#if isLoading}
    <p>Loading scoreboard...</p>
  {/if}

  <form on:submit={submitScoreboard}>
    <fieldset
      disabled={isSaving ||
        isLoading ||
        (!!scoreboardId && !latestScoreboard)}
    >
      <div>
        <label>
          <input
            type="checkbox"
            checked={isTeams}
            on:change={handleTeamModeChange}
          />

          Is this a teams scoreboard?
        </label>
      </div>

      <div>
        <label>
          Stream URL:

          <input
            type="text"
            value={streamUrl}
            on:input={handleStreamUrlInput}
            required
          />
        </label>
      </div>

      {#if isTeams}
        <div>
          <label>
            # of Teammates

            <input
              type="number"
              value={numberOfTeammates}
              on:input={handleTeamSizeInput}
              min="2"
              step="1"
              disabled={!!scoreboardId}
              required
            />
          </label>

          {#if scoreboardId}
            <p class="configuration-note">
              Existing team rosters are preserved.
            </p>
          {/if}
        </div>
      {/if}

      <div>
        <label>
          Scoreboard Name:

          <input
            type="text"
            value={scoreboardName}
            on:input={handleScoreboardNameInput}
            required
          />
        </label>
      </div>

      <div>
        <button
          type="submit"
          disabled={!!scoreboardId &&
            dirtyFields.size === 0}
        >
          {#if isSaving}
            Saving...
          {:else if scoreboardId}
            Update Scoreboard
          {:else}
            Add Scoreboard
          {/if}
        </button>

        {#if dirtyFields.size > 0}
          <button
            type="button"
            on:click={discardLocalChanges}
          >
            Discard Changes
          </button>
        {/if}
      </div>
    </fieldset>
  </form>
</div>

<style>
  .back-button {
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

  :global(.back-button a) {
    color: white;
  }

  fieldset {
    border: none;
    padding: 0;
    margin: 0;
    min-width: 0;
  }

  .configuration-note {
    font-size: 0.85rem;
    opacity: 0.75;
  }
</style>