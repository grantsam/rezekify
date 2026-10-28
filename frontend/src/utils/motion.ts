/**
 * Shared motion transitions & props for HeroUI Modals & Popups.
 * Ensures consistent, fluid spring scale-up & fade entrance without frozen popups.
 */
export const MODAL_MOTION_PROPS = {
  variants: {
    enter: {
      scale: 1,
      y: 0,
      opacity: 1,
      transition: {
        duration: 0.24,
        ease: [0.16, 1, 0.3, 1] as const,
      },
    },
    exit: {
      scale: 0.95,
      y: 8,
      opacity: 0,
      transition: {
        duration: 0.16,
        ease: 'easeOut' as const,
      },
    },
  },
};
