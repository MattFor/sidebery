export interface TabLayoutTab {
  url: string
  title: string
  panelName?: string
  pinned?: boolean
  lvl?: number
  folded?: boolean
  containerId?: string
  customTitle?: string
  customColor?: string
  discarded?: boolean
}

export interface TabLayout {
  id: ID
  name: string
  time: number
  tabs: TabLayoutTab[]
}
