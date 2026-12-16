<script setup lang="ts">
/**
 * The links to the other games on kan-game.app and to the portal (docs/DESIGN.md
 * 「ほかのゲームへの導線」). HOME always shows them at its foot; the puzzle screen shows them under
 * the round buttons, unless the screen is too short for that (the media query below, so the choice
 * follows a rotation or a resized window). HOME keeps them reachable on such a screen
 */
import { useI18n } from 'vue-i18n';
import { portalUrl } from '@/api/id';
import { otherGameLinks } from '@/lib/otherGames';

defineProps<{ place: 'home' | 'puzzle' }>();

const { t } = useI18n();

const games = otherGameLinks();
// The portal keeps api/id.ts's portalUrl, which also reaches the kan/game started beside this one
// on the dev machine
const portalTop = portalUrl('/');
</script>

<template>
  <nav :class="['other-games', place]" :aria-label="t('otherGames.title')">
    <span class="other-games-label" aria-hidden="true">{{ t('otherGames.title') }}</span>
    <a
      v-for="game in games"
      :key="game.id"
      class="other-game-link"
      :href="game.href"
      :title="game.description"
    >
      <img class="other-game-icon" :src="game.icon" alt="" width="20" height="20" draggable="false" />{{ game.title }}
    </a>
    <a class="other-game-link" :href="portalTop">{{ t('otherGames.all') }}</a>
  </nav>
</template>

<style scoped>
.other-games {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  padding-top: 4px;
  border-top: 1px solid var(--border);
  font-size: 12px;
  color: var(--text-muted);
}

/* HOME has room: the label shows and the row wraps */
.other-games.home {
  flex-wrap: wrap;
  gap: 0 12px;
}

/* On the puzzle screen, one line whatever the number of games: the height below assumes it. A
 * row too wide for the screen scrolls sideways. The label would crowd a 320px row */
.other-games.puzzle {
  justify-content: safe center;
  gap: 12px;
  overflow-x: auto;
  white-space: nowrap;
  margin-top: 10px;
}
.other-games.puzzle .other-games-label {
  display: none;
}

.other-game-link {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  color: inherit;
  text-underline-offset: 3px;
}

.other-game-icon {
  width: 20px;
  height: 20px;
  border-radius: 5px;
}

/* A screen too short for the row under the round buttons without shrinking the board: the puzzle
 * screen leaves it out, and it stays on HOME (measured in docs/DESIGN.md) */
@media (max-height: 615px), (min-width: 376px) and (max-height: 670px), (min-width: 431px) and (max-height: 719px) {
  .other-games.puzzle {
    display: none;
  }
}
</style>
