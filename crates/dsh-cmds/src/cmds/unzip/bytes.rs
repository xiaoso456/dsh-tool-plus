//! Numbers in the byte order of archives.

fn part<const N: usize>(data: &[u8], at: usize) -> [u8; N] {
	data[at..at + N].try_into().expect("the length is that of the slice")
}

pub fn u16_at(data: &[u8], at: usize) -> u16 {
	u16::from_le_bytes(part(data, at))
}

pub fn u32_at(data: &[u8], at: usize) -> u32 {
	u32::from_le_bytes(part(data, at))
}

pub fn u64_at(data: &[u8], at: usize) -> u64 {
	u64::from_le_bytes(part(data, at))
}
