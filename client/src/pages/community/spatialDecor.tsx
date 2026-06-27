import workstationPng from '../../assets/spatial-room/furniture/workstation-v2.png'
import centerSofaPng from '../../assets/spatial-room/furniture/center-sofa-v2.png'
import musicBoothPng from '../../assets/spatial-room/furniture/music-booth-v2.png'
import musicNoteLightPng from '../../assets/spatial-room/furniture/music-note-light-v2.png'
import libraryCornerPng from '../../assets/spatial-room/furniture/library-corner-v2.png'
import libraryLightPng from '../../assets/spatial-room/furniture/library-light-v2.png'

type FurnitureArtProps = {
  src: string
  width: number
  height: number
  lightSrc?: string
}

function FurnitureArt({ src, width, height, lightSrc }: FurnitureArtProps) {
  return (
    <>
      <img className="sp-furniture-art" src={src} width={width} height={height} alt="" draggable={false} />
      {lightSrc && <img className="sp-furniture-light" src={lightSrc} width={width} height={height} alt="" draggable={false} />}
    </>
  )
}

export function DeskArt() {
  return <FurnitureArt src={workstationPng} width={132} height={107} />
}

export function SofaArt() {
  return <FurnitureArt src={centerSofaPng} width={210} height={144} />
}

export function SpeakersArt() {
  return <FurnitureArt src={musicBoothPng} lightSrc={musicNoteLightPng} width={126} height={98} />
}

export function LibraryArt() {
  return <FurnitureArt src={libraryCornerPng} lightSrc={libraryLightPng} width={210} height={170} />
}
