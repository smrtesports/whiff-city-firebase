export const tournamentQuery = `
  query Tournament($slug: String) {
    tournament(slug: $slug) {
      id
    }
  }
`;

export const streamQueueQuery = `
  query TournamentQuery($tournamentId: ID!) {
    streamQueue(tournamentId: $tournamentId) {
      id
      stream {
        streamName
      }
      sets {
        id
        fullRoundText
        round
        state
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
                location {
                  country
                  state
                }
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
  }
`;

export const phaseGroupSetsQuery = `
  query PhaseGroupSets($phaseGroupId: ID!) {
    phaseGroup(id: $phaseGroupId) {
      id
      sets(
        page: 1
        perPage: 500
        sortType: STANDARD
      ) {
        nodes {
          id
          fullRoundText
          round
          state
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
                  location {
                    country
                    state
                  }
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
    }
  }
`;
