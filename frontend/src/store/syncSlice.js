import { createSlice, createAsyncThunk } from '@reduxjs/toolkit'
import api from '../api/client'

// ── Thunks ────────────────────────────────────────────────────────────────────

export const fetchPlaylists = createAsyncThunk(
  'sync/fetchPlaylists',
  async (sourceId, { rejectWithValue }) => {
    try {
      const res = await api.get(`/sources/${sourceId}/playlists/`)
      return { sourceId, playlists: res.data.playlists }
    } catch (err) {
      const raw = err.response?.data?.error || ''
      // Special case: Spotify Premium required for playlist API
      if (typeof raw === 'string' && raw.includes('Active premium subscription required for the owner of the app')) {
        return rejectWithValue(
          'Spotify requires an active Premium subscription on the Spotify account that owns this app before playlists can be fetched. ' +
          'If you just upgraded, it can take a few hours before requests are allowed again.',
        )
      }
      return rejectWithValue(raw || 'Failed to load playlists')
    }
  },
)

// Legacy single-source job creation (kept for backward compatibility)
export const createSyncJob = createAsyncThunk(
  'sync/createJob',
  async ({ sourceFromId, sourceToId, playlistId, playlistName }, { rejectWithValue }) => {
    try {
      const res = await api.post('/sync/', {
        source_from: sourceFromId,
        source_to: sourceToId,
        playlist_id: playlistId,
        playlist_name: playlistName,
      })
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Failed to create sync job')
    }
  },
)

// New multi-source / multi-destination job creation
export const createMultiSyncJob = createAsyncThunk(
  'sync/createMultiJob',
  async (payload, { rejectWithValue }) => {
    try {
      const res = await api.post('/sync/', payload)
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Failed to create sync job')
    }
  },
)

export const analyzeSyncJob = createAsyncThunk(
  'sync/analyze',
  async (jobId, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/analyze/`)
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Failed to start analysis')
    }
  },
)

export const pollSyncJob = createAsyncThunk(
  'sync/poll',
  async (jobId, { rejectWithValue }) => {
    try {
      const res = await api.get(`/sync/${jobId}/`)
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Failed to fetch job status')
    }
  },
)

export const uploadTrack = createAsyncThunk(
  'sync/uploadTrack',
  async ({ jobId, trackId }, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/tracks/${trackId}/upload/`)
      return res.data  // returns the updated track
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Upload failed')
    }
  },
)

export const skipTrack = createAsyncThunk(
  'sync/skipTrack',
  async ({ jobId, trackId }, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/tracks/${trackId}/skip/`)
      return res.data  // returns the updated track
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Skip failed')
    }
  },
)

export const confirmTrack = createAsyncThunk(
  'sync/confirmTrack',
  async ({ jobId, trackId }, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/tracks/${trackId}/confirm/`)
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Confirm failed')
    }
  },
)

export const rejectTrack = createAsyncThunk(
  'sync/rejectTrack',
  async ({ jobId, trackId }, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/tracks/${trackId}/reject/`)
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Reject failed')
    }
  },
)

export const pushToPlaylist = createAsyncThunk(
  'sync/push',
  async ({ jobId, targetPlaylistId, newPlaylistName, destinationId, destinations }, { rejectWithValue }) => {
    try {
      let body
      if (Array.isArray(destinations) && destinations.length > 0) {
        // Multi-destination batch payload
        body = { destinations }
      } else if (destinationId !== undefined) {
        // New multi-destination payload: one destination object per call
        body = {
          destinations: [
            {
              destination_id: destinationId,
              playlist_id: targetPlaylistId || null,
              new_playlist_name: newPlaylistName || '',
            },
          ],
        }
      } else {
        // Legacy single-destination payload
        body = {
          target_playlist_id: targetPlaylistId || null,
          new_playlist_name: newPlaylistName || '',
        }
      }
      const res = await api.post(`/sync/${jobId}/push/`, body)
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Push failed')
    }
  },
)

export const loadJob = createAsyncThunk(
  'sync/loadJob',
  async (jobId, { rejectWithValue }) => {
    try {
      const res = await api.get(`/sync/${jobId}/`)
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Failed to load job')
    }
  },
)

export const selectMatch = createAsyncThunk(
  'sync/selectMatch',
  async ({ jobId, trackId, videoId }, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/tracks/${trackId}/select/`, { video_id: videoId })
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Failed to select match')
    }
  },
)

export const unconfirmTrack = createAsyncThunk(
  'sync/unconfirmTrack',
  async ({ jobId, trackId }, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/tracks/${trackId}/unconfirm/`)
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Unconfirm failed')
    }
  },
)

export const confirmAllTracks = createAsyncThunk(
  'sync/confirmAll',
  async (jobId, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/confirm-all/`)
      return res.data  // { confirmed: N, tracks: [...] }
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Confirm all failed')
    }
  },
)

export const resolveTrackUrl = createAsyncThunk(
  'sync/resolveTrackUrl',
  async ({ jobId, trackId, url }, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/tracks/${trackId}/resolve-url/`, { url })
      return res.data  // { video_id, title, artist }
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Failed to resolve URL')
    }
  },
)

export const stopSyncJob = createAsyncThunk(
  'sync/stopJob',
  async (jobId, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/stop/`)
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Failed to stop sync')
    }
  },
)

export const fetchSyncLog = createAsyncThunk(
  'sync/fetchLog',
  async (_, { rejectWithValue }) => {
    try {
      const res = await api.get('/sync/log/')
      return res.data.jobs
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Failed to load sync log')
    }
  },
)

// Match-level actions for multi-destination jobs
export const confirmMatch = createAsyncThunk(
  'sync/confirmMatch',
  async ({ jobId, matchId }, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/matches/${matchId}/confirm/`)
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Confirm failed')
    }
  },
)

export const rejectMatch = createAsyncThunk(
  'sync/rejectMatch',
  async ({ jobId, matchId }, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/matches/${matchId}/reject/`)
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Reject failed')
    }
  },
)

export const unconfirmMatch = createAsyncThunk(
  'sync/unconfirmMatch',
  async ({ jobId, matchId }, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/matches/${matchId}/unconfirm/`)
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Unconfirm failed')
    }
  },
)

export const selectMatchForDestination = createAsyncThunk(
  'sync/selectMatchForDestination',
  async ({ jobId, matchId, videoId }, { rejectWithValue }) => {
    try {
      const res = await api.post(`/sync/${jobId}/matches/${matchId}/select/`, { video_id: videoId })
      return res.data
    } catch (err) {
      return rejectWithValue(err.response?.data?.error || 'Failed to select match')
    }
  },
)

// ── Helpers ───────────────────────────────────────────────────────────────────

function replaceTrack(tracks, updated) {
  return tracks.map((t) => (t.id === updated.id ? updated : t))
}

function replaceMatch(matches, updated) {
  return matches.map((m) => (m.id === updated.id ? updated : m))
}

// ── Slice ─────────────────────────────────────────────────────────────────────

const syncSlice = createSlice({
  name: 'sync',
  initialState: {
    // Playlists per source id: { [sourceId]: [...] }
    playlists: {},
    playlistsLoading: false,
    // Per-source loading state: { [sourceId]: true/false }
    playlistsLoadingById: {},

    // Active sync job
    job: null,
    jobLoading: false,

    // Multi-source job setup (local configuration before creating a job)
    sourcePlaylists: [],   // [{source_id, playlist_id, playlist_name}]
    destinations: [],      // [source_id]
    direction: 'one_way',  // 'one_way' | 'bidirectional'

    // Push state
    pushLoading: false,

    // Sync history log
    syncLog: [],
    syncLogLoading: false,

    error: null,
  },
  reducers: {
    clearJob: (state) => {
      state.job = null
      state.error = null
    },
    clearError: (state) => {
      state.error = null
    },
    setSyncConfig: (state, action) => {
      const { sourcePlaylists, destinations, direction } = action.payload
      if (sourcePlaylists !== undefined) state.sourcePlaylists = sourcePlaylists
      if (destinations !== undefined) state.destinations = destinations
      if (direction) state.direction = direction
    },
  },
  extraReducers: (builder) => {
    builder
      // fetchPlaylists
      .addCase(fetchPlaylists.pending, (state, action) => {
        state.playlistsLoading = true
        state.playlistsLoadingById[action.meta.arg] = true
        state.error = null
      })
      .addCase(fetchPlaylists.fulfilled, (state, action) => {
        state.playlistsLoadingById[action.payload.sourceId] = false
        state.playlists[action.payload.sourceId] = action.payload.playlists
        // Global flag is false only when no source is still loading
        state.playlistsLoading = Object.values(state.playlistsLoadingById).some(Boolean)
      })
      .addCase(fetchPlaylists.rejected, (state, action) => {
        state.playlistsLoadingById[action.meta.arg] = false
        state.playlistsLoading = Object.values(state.playlistsLoadingById).some(Boolean)
        state.error = action.payload
      })

      // createSyncJob
      .addCase(createSyncJob.pending, (state) => {
        state.jobLoading = true
        state.error = null
      })
      .addCase(createSyncJob.fulfilled, (state, action) => {
        state.jobLoading = false
        state.job = action.payload
      })
      .addCase(createSyncJob.rejected, (state, action) => {
        state.jobLoading = false
        state.error = action.payload
      })

      // createMultiSyncJob
      .addCase(createMultiSyncJob.pending, (state) => {
        state.jobLoading = true
        state.error = null
      })
      .addCase(createMultiSyncJob.fulfilled, (state, action) => {
        state.jobLoading = false
        state.job = action.payload
      })
      .addCase(createMultiSyncJob.rejected, (state, action) => {
        state.jobLoading = false
        state.error = action.payload
      })

      // analyzeSyncJob — updates job status
      .addCase(analyzeSyncJob.fulfilled, (state, action) => {
        if (state.job) state.job = { ...state.job, ...action.payload }
      })
      .addCase(analyzeSyncJob.rejected, (state, action) => {
        state.error = action.payload
      })

      // pollSyncJob — replaces entire job (includes updated tracks)
      .addCase(pollSyncJob.fulfilled, (state, action) => {
        state.job = action.payload
      })

      // uploadTrack / skipTrack — update the individual track in place
      .addCase(uploadTrack.fulfilled, (state, action) => {
        if (state.job?.tracks) {
          state.job.tracks = replaceTrack(state.job.tracks, action.payload)
        }
      })
      .addCase(uploadTrack.rejected, (state, action) => {
        state.error = action.payload
      })

      .addCase(skipTrack.fulfilled, (state, action) => {
        if (state.job?.tracks) {
          state.job.tracks = replaceTrack(state.job.tracks, action.payload)
        }
      })
      .addCase(skipTrack.rejected, (state, action) => {
        state.error = action.payload
      })

      .addCase(confirmTrack.fulfilled, (state, action) => {
        if (state.job?.tracks) {
          const updated = action.payload
          const targetId = updated.target_video_id
          state.job.tracks = state.job.tracks.map((t) => {
            // Replace the explicitly updated track
            if (t.id === updated.id) {
              return updated
            }
            // Mirror backend auto-confirm: mark sibling tracks that resolved to
            // the same target on this platform as confirmed so the UI updates
            // immediately without waiting for polling.
            if (targetId && t.target_video_id === targetId) {
              return { ...t, user_feedback: 'confirmed', status: 'matched' }
            }
            return t
          })
        }
      })
      .addCase(confirmTrack.rejected, (state, action) => {
        state.error = action.payload
      })

      .addCase(rejectTrack.fulfilled, (state, action) => {
        if (state.job?.tracks) {
          state.job.tracks = replaceTrack(state.job.tracks, action.payload)
        }
      })
      .addCase(rejectTrack.rejected, (state, action) => {
        state.error = action.payload
      })

      .addCase(selectMatch.fulfilled, (state, action) => {
        if (state.job?.tracks) {
          state.job.tracks = replaceTrack(state.job.tracks, action.payload)
        }
      })
      .addCase(selectMatch.rejected, (state, action) => {
        state.error = action.payload
      })

      .addCase(unconfirmTrack.fulfilled, (state, action) => {
        if (state.job?.tracks) {
          const updated = action.payload
          const targetId = updated.target_video_id
          state.job.tracks = state.job.tracks.map((t) => {
            // Replace the explicitly updated track
            if (t.id === updated.id) {
              return updated
            }
            // Mirror backend auto-unconfirm: clear confirmation on sibling
            // tracks that point to the same target so UI updates immediately.
            if (targetId && t.target_video_id === targetId) {
              return { ...t, user_feedback: '' }
            }
            return t
          })
        }
      })
      .addCase(unconfirmTrack.rejected, (state, action) => {
        state.error = action.payload
      })

      .addCase(confirmAllTracks.fulfilled, (state, action) => {
        if (state.job?.tracks) {
          for (const updated of action.payload.tracks) {
            state.job.tracks = replaceTrack(state.job.tracks, updated)
          }
        }
      })
      .addCase(confirmAllTracks.rejected, (state, action) => {
        state.error = action.payload
      })

      // pushToPlaylist — transitions job to SYNCING; poll updates to DONE
      .addCase(pushToPlaylist.pending, (state) => {
        state.pushLoading = true
        state.error = null
      })
      .addCase(pushToPlaylist.fulfilled, (state) => {
        state.pushLoading = false
        // Backend returns {"status":"syncing"} — not a full job object.
        // Just flip the status so polling kicks in; the poll response will
        // deliver the complete updated job (including id, tracks, etc.).
        if (state.job) state.job = { ...state.job, status: 'syncing' }
      })
      .addCase(pushToPlaylist.rejected, (state, action) => {
        state.pushLoading = false
        state.error = action.payload
      })

      // loadJob — reload full job (used by SyncLogPage Resume)
      .addCase(loadJob.pending, (state) => {
        state.jobLoading = true
        state.error = null
      })
      .addCase(loadJob.fulfilled, (state, action) => {
        state.jobLoading = false
        state.job = action.payload
      })
      .addCase(loadJob.rejected, (state, action) => {
        state.jobLoading = false
        state.error = action.payload
      })

      // fetchSyncLog
      .addCase(fetchSyncLog.pending, (state) => {
        state.syncLogLoading = true
        state.error = null
      })
      .addCase(fetchSyncLog.fulfilled, (state, action) => {
        state.syncLogLoading = false
        state.syncLog = action.payload
      })
      .addCase(fetchSyncLog.rejected, (state, action) => {
        state.syncLogLoading = false
        state.error = action.payload
      })

      // stopSyncJob — stop a running sync
      .addCase(stopSyncJob.fulfilled, (state, action) => {
        if (state.job) {
          const { status, error_message } = action.payload || {}
          state.job = {
            ...state.job,
            status: status || 'failed',
            error_message: error_message || state.job.error_message,
          }
        }
      })
      .addCase(stopSyncJob.rejected, (state, action) => {
        state.error = action.payload
      })

      // Match-level updates for multi-destination jobs
      .addCase(confirmMatch.fulfilled, (state, action) => {
        const updated = action.payload
        if (state.job?.tracks) {
          for (const track of state.job.tracks) {
            if (track.destination_matches) {
              const targetId = updated.target_video_id
              track.destination_matches = track.destination_matches.map((m) => {
                // Replace the explicitly updated match
                if (m.id === updated.id) {
                  return updated
                }
                // Mirror backend auto-confirm for multi-destination: confirm
                // sibling matches with the same target so UI reflects it
                // immediately across playlists for this platform.
                if (targetId && m.target_video_id === targetId) {
                  return { ...m, user_feedback: 'confirmed', status: 'matched' }
                }
                return m
              })
            }
          }
        }
      })
      .addCase(confirmMatch.rejected, (state, action) => {
        state.error = action.payload
      })
      .addCase(rejectMatch.fulfilled, (state, action) => {
        const updated = action.payload
        if (state.job?.tracks) {
          for (const track of state.job.tracks) {
            if (track.destination_matches) {
              track.destination_matches = replaceMatch(track.destination_matches, updated)
            }
          }
        }
      })
      .addCase(rejectMatch.rejected, (state, action) => {
        state.error = action.payload
      })
      .addCase(selectMatchForDestination.fulfilled, (state, action) => {
        const updated = action.payload
        if (state.job?.tracks) {
          for (const track of state.job.tracks) {
            if (track.destination_matches) {
              track.destination_matches = replaceMatch(track.destination_matches, updated)
            }
          }
        }
      })
      .addCase(selectMatchForDestination.rejected, (state, action) => {
        state.error = action.payload
      })
      .addCase(unconfirmMatch.fulfilled, (state, action) => {
        const updated = action.payload
        if (state.job?.tracks) {
          for (const track of state.job.tracks) {
            if (track.destination_matches) {
              const targetId = updated.target_video_id
              track.destination_matches = track.destination_matches.map((m) => {
                // Replace explicitly updated match
                if (m.id === updated.id) {
                  return updated
                }
                // Mirror backend auto-unconfirm: clear confirmation on sibling
                // matches that share the same target.
                if (targetId && m.target_video_id === targetId) {
                  return { ...m, user_feedback: '' }
                }
                return m
              })
            }
          }
        }
      })
      .addCase(unconfirmMatch.rejected, (state, action) => {
        state.error = action.payload
      })
  },
})

export const { clearJob, clearError, setSyncConfig } = syncSlice.actions
export default syncSlice.reducer
